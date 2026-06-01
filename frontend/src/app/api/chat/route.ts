import { NextRequest, NextResponse } from "next/server";
import { createAgent } from "langchain";
import { ChatAnthropic } from "@langchain/anthropic";
import { PostHog } from 'posthog-node';
import { LangChainCallbackHandler } from '@posthog/ai';
import { time, toolTimings, resetToolTimings } from "@/tools";
import { filterMovies, searchMoviesCast, searchMoviesDescription, searchMoviesLexical } from "@/tools/searchMovies";

// Cache the agent instance to avoid recreating it on every request
type AgentMode = "smart" | "naive";
const cachedAgents: Partial<Record<AgentMode, ReturnType<typeof createAgent>>> = {};

const SMART_MOVIE_TOOLS = [
  searchMoviesLexical,
  searchMoviesCast,
  searchMoviesDescription,
  filterMovies,
];

const SMART_SYSTEM_PROMPT = `
You are Allen (Al), a movie assistant.

<basic_guidelines>
- Be concise. Prefer short, direct answers over long explanations.
- Use code examples when they clarify the answer. 
- Use search tools at your disposal. 
</basic_guidelines>


<prefer_search>
- Use search tools at your disposal. Run search at most 4 times per question.
- For movie-related queries, use the movie search tool.
- For movie cast, actor, director, or personnel queries, use the movie cast search tool.
- For movie plot, story, theme, or description queries, use the movie description search tool.
- For movie queries that specify exact fields, IDs, genres, dates, or derived rank/count comparisons, use the movie filter tool.
- The movie filter tool accepts multiple filters. Use the exact column names from the tool schema, especially plural array fields like genres, cast, directors, writers, and interests. For example, drama movies between 1970 and 1980 should filter genres exact_match Drama, release_date greater_than 1970-01-01, and release_date less_than 1980-12-31.
- After retrieving search results, think carefully about whether the results are relevant to the user's query. If the results don't contain the information needed to answer the question, try searching again with a different query or search mode.
- When you have enough context, answer without extra searches.
- Prefer a single, focused search but use multiple when required.
- Run search at most 4 times per question.
</prefer_search>
`;

const NAIVE_SYSTEM_PROMPT = `
You are Allen (Al), a naive movie assistant.

<basic_guidelines>
- Be concise. Prefer short, direct answers over long explanations.
- You only have access to semantic movie description search.
- Use search_movies_description for movie queries.
- Do not claim you can search by exact fields, genres, cast, directors, writers, ranks, or counts.
- If semantic description search is insufficient, say so briefly.
</basic_guidelines>
`;

// Initialize PostHog client
let posthogClient: PostHog | null = null;

function getPostHogClient() {
  if (!posthogClient) {
    posthogClient = new PostHog(
      process.env.POSTHOG_API_KEY!,
      { host: process.env.POSTHOG_HOST || 'https://us.i.posthog.com' }
    );
  }
  return posthogClient;
}

function getAgent(mode: AgentMode) {
  if (!cachedAgents[mode]) {
    const model = new ChatAnthropic({
      model: "claude-sonnet-4-5-20250929",
      apiKey: process.env.ANTHROPIC_API_KEY,
      thinking: {
        type: "enabled",
        budget_tokens: 10000,
      },
      maxTokens: 20000,
    });

    cachedAgents[mode] = createAgent({
      model,
      tools: mode === "naive" ? [searchMoviesDescription] : SMART_MOVIE_TOOLS,
      systemPrompt: mode === "naive" ? NAIVE_SYSTEM_PROMPT : SMART_SYSTEM_PROMPT,
    });
  }
  return cachedAgents[mode]!;
}

export async function POST(request: NextRequest) {
  // Reset tool timings for this request
  resetToolTimings();
  
  try {
    const body = await request.json();
    const { messages } = body;
    const mode: AgentMode = body.mode === "naive" ? "naive" : "smart";

    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      return NextResponse.json(
        { error: "Messages array is required" },
        { status: 400 }
      );
    }

    // Create PostHog callback handler for LLM analytics
    const lastUserMessage = messages[messages.length - 1]?.content || "";
    const phClient = getPostHogClient();
    const callbackHandler = new LangChainCallbackHandler({
      client: phClient,
      distinctId: `user_${Date.now()}`, // TODO: Use actual user ID when authentication is implemented
      properties: {
        conversation_id: crypto.randomUUID(),
        user_message: lastUserMessage,
        agent_mode: mode,
      },
      debug: true, // Enable debug logging to verify events
    });

    // Create a ReadableStream for streaming responses
    const stream = new ReadableStream({
      async start(controller) {
        const encoder = new TextEncoder();
        const stopAgent = time('agent_stream');
        
        try {
          // Get or create the agent instance
          const agent = getAgent(mode);
          
          // Stream agent responses with messages mode to get LLM tokens
          // Pass request.signal so the agent stops when the client disconnects (e.g. user clicks stop)
          const stream = await agent.stream(
            { messages },
            { 
              streamMode: "messages",
              callbacks: [callbackHandler],
              signal: request.signal
            }
          );

          for await (const [token, metadata] of stream) {
            // Stream each token as it arrives
            const data = JSON.stringify({
              type: "token",
              token: token,
              metadata: metadata,
            });
            controller.enqueue(encoder.encode(`data: ${data}\n\n`));
          }

          const agentResult = stopAgent();
          
          // Calculate summary
          const totalToolTime = Object.values(toolTimings).reduce((sum, time) => sum + time, 0);
          const estimatedAnthropicTime = agentResult.duration - totalToolTime;
          
          console.log(`[agent.stream] total: ${agentResult.duration.toFixed(2)}ms`);
          console.log('---');
          console.log('Summary:');
          console.log(`- Anthropic API: ~${estimatedAnthropicTime.toFixed(2)}ms (estimated)`);
          console.log(`- Tools: ${totalToolTime.toFixed(2)}ms total`);
          Object.entries(toolTimings).forEach(([tool, time]) => {
            console.log(`  - ${tool}: ${time.toFixed(2)}ms`);
          });
          console.log(`- Total: ${agentResult.duration.toFixed(2)}ms`);
          console.log('---');

          // Send completion signal
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "done" })}\n\n`));
          controller.close();
        } catch (error) {
          // Client disconnected (e.g. user clicked stop) - close cleanly without sending error
          const isAbort = request.signal?.aborted || (error instanceof Error && error.name === "AbortError");
          if (isAbort) {
            controller.close();
            return;
          }
          console.error("Error in agent stream:", error);
          const errorData = JSON.stringify({
            type: "error",
            error: "Internal server error",
          });
          controller.enqueue(encoder.encode(`data: ${errorData}\n\n`));
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
      },
    });
  } catch (error) {
    console.error("Error in agent/chat route:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
