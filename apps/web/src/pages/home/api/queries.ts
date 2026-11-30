import { run } from "@r_masseater/masseater-utils/workers-tracing/effect";
import { createIsomorphicFn } from "@tanstack/react-start";
import { Effect } from "effect";

import { browserClient, createQueries, serverClient } from "#/shared/api";

import type { TodoRoutes } from "./routes.server.ts";

const loadTodoHandle = (): Promise<(request: Request) => Promise<Response>> =>
  run(
    Effect.promise(() => import("./routes.server.ts")).pipe(
      Effect.map((module) => module.handleTodos),
    ),
  );

const client = createIsomorphicFn()
  .server(() => serverClient<TodoRoutes>(loadTodoHandle))
  .client(() => browserClient<TodoRoutes>());

export const todoQueries = createQueries<TodoRoutes>(client());
