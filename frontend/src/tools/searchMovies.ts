import { tool } from "langchain";
import * as z from "zod";
import { getSearchResultsFromShaped } from "@/lib/shaped";
import { time, toolTimings } from "./utils";

const MOVIE_FILTER_COLUMNS = [
  "item_id",
  "movie_title",
  "description",
  "release_date",
  "cast",
  "directors",
  "writers",
  "poster_url",
  "all_poster_urls",
  "imdb_url_new",
  "genres",
  "interests",
  "imdbId",
  "tmdbId",
  "_derived_chronological_rank",
  "_derived_trending_rank",
  "_derived_popular_rank",
  "_derived_interaction_count",
] as const;

type MovieFilterColumn = typeof MOVIE_FILTER_COLUMNS[number];
type MovieFilterOperator = "exact_match" | "greater_than" | "less_than";
type MovieFilterCondition = {
  column: MovieFilterColumn;
  operator: MovieFilterOperator;
  value: string | number;
};

const ARRAY_FILTER_COLUMNS = new Set<MovieFilterColumn>([
  "cast",
  "directors",
  "writers",
  "genres",
  "interests",
]);

const NUMERIC_FILTER_COLUMNS = new Set<MovieFilterColumn>([
  "item_id",
  "tmdbId",
  "_derived_chronological_rank",
  "_derived_trending_rank",
  "_derived_popular_rank",
  "_derived_interaction_count",
]);

function buildMovieFilterPredicate(column: MovieFilterColumn, operator: MovieFilterOperator, paramName: string) {
  if (ARRAY_FILTER_COLUMNS.has(column)) {
    if (operator !== "exact_match") {
      throw new Error(`${column} only supports exact_match filters`);
    }
    return null;
  }

  if (column === "release_date") {
    const value = `timestamp '$${paramName}'`;
    if (operator === "greater_than") {
      return `${column} > ${value}`;
    }
    if (operator === "less_than") {
      return `${column} < ${value}`;
    }
    return `${column} = ${value}`;
  }

  if (NUMERIC_FILTER_COLUMNS.has(column)) {
    const value = `$${paramName}`;
    if (operator === "greater_than") {
      return `${column} > ${value}`;
    }
    if (operator === "less_than") {
      return `${column} < ${value}`;
    }
    return `${column} = ${value}`;
  }

  if (operator !== "exact_match") {
    throw new Error(`${column} only supports exact_match filters`);
  }

  return `${column} = '$${paramName}'`;
}

function getArrayFilterValues(value: unknown) {
  const values = Array.isArray(value) ? value : [value];

  return values.flatMap((entry) =>
    String(entry)
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
  );
}

function compareValues(actual: string | number, expected: string | number, operator: MovieFilterOperator) {
  if (operator === "greater_than") {
    return actual > expected;
  }
  if (operator === "less_than") {
    return actual < expected;
  }
  return actual === expected;
}

function matchesMovieFilter(metadata: Record<string, unknown>, filter: MovieFilterCondition) {
  const actualValue = metadata[filter.column];

  if (ARRAY_FILTER_COLUMNS.has(filter.column)) {
    if (filter.operator !== "exact_match") {
      return false;
    }

    const expected = String(filter.value).toLowerCase();
    return getArrayFilterValues(actualValue).some((value) => value.toLowerCase() === expected);
  }

  if (filter.column === "release_date") {
    const actualTime = new Date(String(actualValue)).getTime();
    const expectedTime = new Date(String(filter.value)).getTime();

    if (!Number.isFinite(actualTime) || !Number.isFinite(expectedTime)) {
      return false;
    }

    return compareValues(actualTime, expectedTime, filter.operator);
  }

  if (NUMERIC_FILTER_COLUMNS.has(filter.column)) {
    const actualNumber = Number(actualValue);
    const expectedNumber = Number(filter.value);

    if (!Number.isFinite(actualNumber) || !Number.isFinite(expectedNumber)) {
      return false;
    }

    return compareValues(actualNumber, expectedNumber, filter.operator);
  }

  if (filter.operator !== "exact_match") {
    return false;
  }

  return String(actualValue) === String(filter.value);
}

export const searchMoviesLexical = tool(
  async (input: { query: string }) => {
    const stopTotal = time('searchMovies_total');

    try {
      const shapedQl = `SELECT *
FROM engine.movielens_demo_v2.retrieve(
  text_search(
    query='$query',  
    mode='lexical',  
    fuzziness=2,
    limit=50
  )
)
LIMIT 50`
      const params = {
        query: input.query
      }

      // Shaped API timing
      const stopShaped = time('searchMovies_shaped_api');
      const results = await getSearchResultsFromShaped("movielens_demo_v2", shapedQl, params);
      const shapedResult = stopShaped();

      // Formatting timing
      const stopFormat = time('searchMovies_format');
      const formatted = JSON.stringify(
        results.slice(0, 50).map((r) => ({
          id: r.id,
          score: r.score,
          metadata: r.metadata,
        }))
      );
      const formatResult = stopFormat();
      const totalResult = stopTotal();

      toolTimings['searchMovies'] = totalResult.duration;
      console.log(`[searchMovies] shaped_api: ${shapedResult.duration.toFixed(2)}ms, format: ${formatResult.duration.toFixed(2)}ms, total: ${totalResult.duration.toFixed(2)}ms`);

      return formatted;
    } catch (error) {
      const totalResult = stopTotal();
      toolTimings['searchMovies'] = totalResult.duration;

      // Log error for Vercel logs
      console.error(`[searchMovies] Error during lexical search:`, {
        query: input.query,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
        duration: totalResult.duration
      });

      // Return error message to agent
      const errorMessage = error instanceof Error ? error.message : String(error);
      return JSON.stringify({
        error: "Search failed",
        details: errorMessage,
        message: "I encountered an error while searching movies. The search service may be temporarily unavailable."
      });
    }
  },
  {
    name: "search_movies",
    description: "Search the MovieLens movie catalog for relevant movies using lexical search",
    schema: z.object({
      query: z.string().describe("The movie search query to find relevant movies"),
    }),
  }
);

export const searchMoviesCast = tool(
  async (input: { query: string }) => {
    const stopTotal = time('searchMoviesCast_total');

    try {
      const shapedQl = `SELECT *
FROM engine.movielens_demo_v2.retrieve(
  text_search(
    query='$query',
    mode='vector',
    text_embedding_ref='personnel_embedding',
    limit=50
  )
)
LIMIT 50`
      const params = {
        query: input.query
      }

      // Shaped API timing
      const stopShaped = time('searchMoviesCast_shaped_api');
      const results = await getSearchResultsFromShaped("movielens_demo_v2", shapedQl, params);
      const shapedResult = stopShaped();

      // Formatting timing
      const stopFormat = time('searchMoviesCast_format');
      const formatted = JSON.stringify(
        results.slice(0, 50).map((r) => ({
          id: r.id,
          score: r.score,
          metadata: r.metadata,
        }))
      );
      const formatResult = stopFormat();
      const totalResult = stopTotal();

      toolTimings['searchMoviesCast'] = totalResult.duration;
      console.log(`[searchMoviesCast] shaped_api: ${shapedResult.duration.toFixed(2)}ms, format: ${formatResult.duration.toFixed(2)}ms, total: ${totalResult.duration.toFixed(2)}ms`);

      return formatted;
    } catch (error) {
      const totalResult = stopTotal();
      toolTimings['searchMoviesCast'] = totalResult.duration;

      // Log error for Vercel logs
      console.error(`[searchMoviesCast] Error during cast search:`, {
        query: input.query,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
        duration: totalResult.duration
      });

      // Return error message to agent
      const errorMessage = error instanceof Error ? error.message : String(error);
      return JSON.stringify({
        error: "Search failed",
        details: errorMessage,
        message: "I encountered an error while searching movies by cast. The search service may be temporarily unavailable."
      });
    }
  },
  {
    name: "search_movies_cast",
    description: "Search the MovieLens movie catalog by cast, actors, directors, and other personnel using vector search",
    schema: z.object({
      query: z.string().describe("The cast, actor, director, or personnel search query to find relevant movies"),
    }),
  }
);

export const searchMoviesDescription = tool(
  async (input: { query: string }) => {
    const stopTotal = time('searchMoviesDescription_total');

    try {
      const shapedQl = `SELECT *
FROM engine.movielens_demo_v2.retrieve(
  text_search(
    query='$query',
    mode='vector',
    text_embedding_ref='description_content_embedding',
    limit=50
  )
)
LIMIT 50`
      const params = {
        query: input.query
      }

      // Shaped API timing
      const stopShaped = time('searchMoviesDescription_shaped_api');
      const results = await getSearchResultsFromShaped("movielens_demo_v2", shapedQl, params);
      const shapedResult = stopShaped();

      // Formatting timing
      const stopFormat = time('searchMoviesDescription_format');
      const formatted = JSON.stringify(
        results.slice(0, 50).map((r) => ({
          id: r.id,
          score: r.score,
          metadata: r.metadata,
        }))
      );
      const formatResult = stopFormat();
      const totalResult = stopTotal();

      toolTimings['searchMoviesDescription'] = totalResult.duration;
      console.log(`[searchMoviesDescription] shaped_api: ${shapedResult.duration.toFixed(2)}ms, format: ${formatResult.duration.toFixed(2)}ms, total: ${totalResult.duration.toFixed(2)}ms`);

      return formatted;
    } catch (error) {
      const totalResult = stopTotal();
      toolTimings['searchMoviesDescription'] = totalResult.duration;

      // Log error for Vercel logs
      console.error(`[searchMoviesDescription] Error during description search:`, {
        query: input.query,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
        duration: totalResult.duration
      });

      // Return error message to agent
      const errorMessage = error instanceof Error ? error.message : String(error);
      return JSON.stringify({
        error: "Search failed",
        details: errorMessage,
        message: "I encountered an error while searching movies by description. The search service may be temporarily unavailable."
      });
    }
  },
  {
    name: "search_movies_description",
    description: "Search the MovieLens movie catalog by plot, story, and description using vector search",
    schema: z.object({
      query: z.string().describe("The plot, story, theme, or description search query to find relevant movies"),
    }),
  }
);

export const filterMovies = tool(
  async (input: {
    filters: MovieFilterCondition[];
  }) => {
    const stopTotal = time('filterMovies_total');

    try {
      const params: Record<string, string | number> = {};
      const predicates = input.filters.map((filter, index) => {
        const paramName = `filter_value_${index}`;
        if (NUMERIC_FILTER_COLUMNS.has(filter.column)) {
          const numericValue = Number(filter.value);
          if (!Number.isFinite(numericValue)) {
            throw new Error(`${filter.column} requires a numeric filter value`);
          }
          params[paramName] = numericValue;
        } else {
          params[paramName] = String(filter.value);
        }
        return buildMovieFilterPredicate(filter.column, filter.operator, paramName);
      }).filter((predicate): predicate is string => predicate !== null);
      const limit = input.filters.some((filter) => ARRAY_FILTER_COLUMNS.has(filter.column)) ? 500 : 50;
      const shapedQl = `SELECT *
FROM engine.movielens_demo_v2.items
${predicates.length > 0 ? `WHERE ${predicates.join("\n  AND ")}` : ""}
LIMIT ${limit}`

      // Shaped API timing
      const stopShaped = time('filterMovies_shaped_api');
      const results = await getSearchResultsFromShaped("movielens_demo_v2", shapedQl, params);
      const shapedResult = stopShaped();

      // Formatting timing
      const stopFormat = time('filterMovies_format');
      const filteredResults = results.filter((result) =>
        input.filters.every((filter) => matchesMovieFilter(result.metadata, filter))
      );
      const formatted = JSON.stringify(
        filteredResults.slice(0, 50).map((r) => ({
          id: r.id,
          score: r.score,
          metadata: r.metadata,
        }))
      );
      const formatResult = stopFormat();
      const totalResult = stopTotal();

      toolTimings['filterMovies'] = totalResult.duration;
      console.log(`[filterMovies] shaped_api: ${shapedResult.duration.toFixed(2)}ms, format: ${formatResult.duration.toFixed(2)}ms, total: ${totalResult.duration.toFixed(2)}ms`);

      return formatted;
    } catch (error) {
      const totalResult = stopTotal();
      toolTimings['filterMovies'] = totalResult.duration;

      // Log error for Vercel logs
      console.error(`[filterMovies] Error during filter:`, {
        filters: input.filters,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
        duration: totalResult.duration
      });

      // Return error message to agent
      const errorMessage = error instanceof Error ? error.message : String(error);
      return JSON.stringify({
        error: "Filter failed",
        details: errorMessage,
        message: "I encountered an error while filtering movies. Check that the selected column supports the requested operator."
      });
    }
  },
  {
    name: "filter_movies",
    description: "Filter MovieLens movies by one or more whitelisted column conditions using exact match, greater than, or less than comparisons",
    schema: z.object({
      filters: z.array(z.object({
        column: z.enum(MOVIE_FILTER_COLUMNS).describe(`The movie column to filter on. Supported columns: ${MOVIE_FILTER_COLUMNS.join(", ")}`),
        operator: z.enum(["exact_match", "greater_than", "less_than"])
          .describe("Use exact_match for IDs, titles, genres, cast, directors, writers, tags, and URLs. Use greater_than or less_than for release_date, item_id, tmdbId, and derived metric columns."),
        value: z.union([z.string(), z.number()]).describe("The value to compare against. Use actor/genre names for array columns, identifiers for ID columns, and ISO-like dates for release_date."),
      })).min(1).describe("Filter conditions to combine with AND. Example: genres exact_match Drama, release_date greater_than 1970-01-01, release_date less_than 1980-12-31."),
    }),
  }
);
