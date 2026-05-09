import "server-only";

import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  lt,
  type SQL,
  sql,
  sum,
} from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { ArtifactKind } from "@/components/chat/artifact";
import type { VisibilityType } from "@/components/chat/visibility-selector";
import { ChatbotError } from "../errors";
import { generateUUID } from "../utils";
import {
  type Chat,
  chat,
  type DBMessage,
  document,
  type GeneratedFileRow,
  generatedFile,
  message,
  type Suggestion,
  stream,
  suggestion,
  type Task,
  type TaskAudit,
  type TaskEvent,
  type TaskSchedule,
  type TaskStep,
  task,
  taskAudit,
  taskEvent,
  taskSchedule,
  taskStep,
  type User,
  user,
  vote,
} from "./schema";
import { generateHashedPassword } from "./utils";

const client = postgres(process.env.POSTGRES_URL ?? "");
const db = drizzle(client);

export async function getUser(email: string): Promise<User[]> {
  try {
    return await db.select().from(user).where(eq(user.email, email));
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get user by email"
    );
  }
}

export async function createUser(email: string, password: string) {
  const hashedPassword = generateHashedPassword(password);

  try {
    return await db.insert(user).values({ email, password: hashedPassword });
  } catch (_error) {
    throw new ChatbotError("bad_request:database", "Failed to create user");
  }
}

export async function createGuestUser() {
  const email = `guest-${Date.now()}`;
  const password = generateHashedPassword(generateUUID());

  try {
    return await db.insert(user).values({ email, password }).returning({
      id: user.id,
      email: user.email,
    });
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to create guest user"
    );
  }
}

export async function saveChat({
  id,
  userId,
  title,
  visibility,
}: {
  id: string;
  userId: string;
  title: string;
  visibility: VisibilityType;
}) {
  try {
    return await db.insert(chat).values({
      id,
      createdAt: new Date(),
      userId,
      title,
      visibility,
    });
  } catch (_error) {
    throw new ChatbotError("bad_request:database", "Failed to save chat");
  }
}

export async function deleteChatById({ id }: { id: string }) {
  try {
    await db.delete(vote).where(eq(vote.chatId, id));
    await db.delete(message).where(eq(message.chatId, id));
    await db.delete(stream).where(eq(stream.chatId, id));

    const [chatsDeleted] = await db
      .delete(chat)
      .where(eq(chat.id, id))
      .returning();
    return chatsDeleted;
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to delete chat by id"
    );
  }
}

export async function deleteAllChatsByUserId({ userId }: { userId: string }) {
  try {
    const userChats = await db
      .select({ id: chat.id })
      .from(chat)
      .where(eq(chat.userId, userId));

    if (userChats.length === 0) {
      return { deletedCount: 0 };
    }

    const chatIds = userChats.map((c) => c.id);

    await db.delete(vote).where(inArray(vote.chatId, chatIds));
    await db.delete(message).where(inArray(message.chatId, chatIds));
    await db.delete(stream).where(inArray(stream.chatId, chatIds));

    const deletedChats = await db
      .delete(chat)
      .where(eq(chat.userId, userId))
      .returning();

    return { deletedCount: deletedChats.length };
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to delete all chats by user id"
    );
  }
}

export async function getChatsByUserId({
  id,
  limit,
  startingAfter,
  endingBefore,
}: {
  id: string;
  limit: number;
  startingAfter: string | null;
  endingBefore: string | null;
}) {
  try {
    const extendedLimit = limit + 1;

    const query = (whereCondition?: SQL<unknown>) =>
      db
        .select()
        .from(chat)
        .where(
          whereCondition
            ? and(whereCondition, eq(chat.userId, id))
            : eq(chat.userId, id)
        )
        .orderBy(desc(chat.createdAt))
        .limit(extendedLimit);

    let filteredChats: Chat[] = [];

    if (startingAfter) {
      const [selectedChat] = await db
        .select()
        .from(chat)
        .where(eq(chat.id, startingAfter))
        .limit(1);

      if (!selectedChat) {
        throw new ChatbotError(
          "not_found:database",
          `Chat with id ${startingAfter} not found`
        );
      }

      filteredChats = await query(gt(chat.createdAt, selectedChat.createdAt));
    } else if (endingBefore) {
      const [selectedChat] = await db
        .select()
        .from(chat)
        .where(eq(chat.id, endingBefore))
        .limit(1);

      if (!selectedChat) {
        throw new ChatbotError(
          "not_found:database",
          `Chat with id ${endingBefore} not found`
        );
      }

      filteredChats = await query(lt(chat.createdAt, selectedChat.createdAt));
    } else {
      filteredChats = await query();
    }

    const hasMore = filteredChats.length > limit;

    return {
      chats: hasMore ? filteredChats.slice(0, limit) : filteredChats,
      hasMore,
    };
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get chats by user id"
    );
  }
}

export async function getChatById({ id }: { id: string }) {
  try {
    const [selectedChat] = await db.select().from(chat).where(eq(chat.id, id));
    if (!selectedChat) {
      return null;
    }

    return selectedChat;
  } catch (_error) {
    throw new ChatbotError("bad_request:database", "Failed to get chat by id");
  }
}

export async function saveMessages({ messages }: { messages: DBMessage[] }) {
  try {
    return await db.insert(message).values(messages);
  } catch (_error) {
    throw new ChatbotError("bad_request:database", "Failed to save messages");
  }
}

export async function updateMessage({
  id,
  parts,
}: {
  id: string;
  parts: DBMessage["parts"];
}) {
  try {
    return await db.update(message).set({ parts }).where(eq(message.id, id));
  } catch (_error) {
    throw new ChatbotError("bad_request:database", "Failed to update message");
  }
}

export async function getMessagesByChatId({ id }: { id: string }) {
  try {
    return await db
      .select()
      .from(message)
      .where(eq(message.chatId, id))
      .orderBy(asc(message.createdAt));
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get messages by chat id"
    );
  }
}

export async function voteMessage({
  chatId,
  messageId,
  type,
}: {
  chatId: string;
  messageId: string;
  type: "up" | "down";
}) {
  try {
    const [existingVote] = await db
      .select()
      .from(vote)
      .where(and(eq(vote.messageId, messageId)));

    if (existingVote) {
      return await db
        .update(vote)
        .set({ isUpvoted: type === "up" })
        .where(and(eq(vote.messageId, messageId), eq(vote.chatId, chatId)));
    }
    return await db.insert(vote).values({
      chatId,
      messageId,
      isUpvoted: type === "up",
    });
  } catch (_error) {
    throw new ChatbotError("bad_request:database", "Failed to vote message");
  }
}

export async function getVotesByChatId({ id }: { id: string }) {
  try {
    return await db.select().from(vote).where(eq(vote.chatId, id));
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get votes by chat id"
    );
  }
}

export async function saveDocument({
  id,
  title,
  kind,
  content,
  userId,
}: {
  id: string;
  title: string;
  kind: ArtifactKind;
  content: string;
  userId: string;
}) {
  try {
    return await db
      .insert(document)
      .values({
        id,
        title,
        kind,
        content,
        userId,
        createdAt: new Date(),
      })
      .returning();
  } catch (_error) {
    throw new ChatbotError("bad_request:database", "Failed to save document");
  }
}

export async function updateDocumentContent({
  id,
  content,
}: {
  id: string;
  content: string;
}) {
  try {
    const docs = await db
      .select()
      .from(document)
      .where(eq(document.id, id))
      .orderBy(desc(document.createdAt))
      .limit(1);

    const latest = docs[0];
    if (!latest) {
      throw new ChatbotError("not_found:database", "Document not found");
    }

    return await db
      .update(document)
      .set({ content })
      .where(and(eq(document.id, id), eq(document.createdAt, latest.createdAt)))
      .returning();
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError(
      "bad_request:database",
      "Failed to update document content"
    );
  }
}

export async function getDocumentsById({ id }: { id: string }) {
  try {
    const documents = await db
      .select()
      .from(document)
      .where(eq(document.id, id))
      .orderBy(asc(document.createdAt));

    return documents;
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get documents by id"
    );
  }
}

export async function getDocumentById({ id }: { id: string }) {
  try {
    const [selectedDocument] = await db
      .select()
      .from(document)
      .where(eq(document.id, id))
      .orderBy(desc(document.createdAt));

    return selectedDocument;
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get document by id"
    );
  }
}

export async function deleteDocumentsByIdAfterTimestamp({
  id,
  timestamp,
}: {
  id: string;
  timestamp: Date;
}) {
  try {
    await db
      .delete(suggestion)
      .where(
        and(
          eq(suggestion.documentId, id),
          gt(suggestion.documentCreatedAt, timestamp)
        )
      );

    return await db
      .delete(document)
      .where(and(eq(document.id, id), gt(document.createdAt, timestamp)))
      .returning();
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to delete documents by id after timestamp"
    );
  }
}

export async function saveSuggestions({
  suggestions,
}: {
  suggestions: Suggestion[];
}) {
  try {
    return await db.insert(suggestion).values(suggestions);
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to save suggestions"
    );
  }
}

export async function getSuggestionsByDocumentId({
  documentId,
}: {
  documentId: string;
}) {
  try {
    return await db
      .select()
      .from(suggestion)
      .where(eq(suggestion.documentId, documentId));
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get suggestions by document id"
    );
  }
}

export async function getMessageById({ id }: { id: string }) {
  try {
    return await db.select().from(message).where(eq(message.id, id));
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get message by id"
    );
  }
}

export async function deleteMessagesByChatIdAfterTimestamp({
  chatId,
  timestamp,
}: {
  chatId: string;
  timestamp: Date;
}) {
  try {
    const messagesToDelete = await db
      .select({ id: message.id })
      .from(message)
      .where(
        and(eq(message.chatId, chatId), gte(message.createdAt, timestamp))
      );

    const messageIds = messagesToDelete.map(
      (currentMessage) => currentMessage.id
    );

    if (messageIds.length > 0) {
      await db
        .delete(vote)
        .where(
          and(eq(vote.chatId, chatId), inArray(vote.messageId, messageIds))
        );

      return await db
        .delete(message)
        .where(
          and(eq(message.chatId, chatId), inArray(message.id, messageIds))
        );
    }
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to delete messages by chat id after timestamp"
    );
  }
}

export async function updateChatVisibilityById({
  chatId,
  visibility,
}: {
  chatId: string;
  visibility: "private" | "public";
}) {
  try {
    return await db.update(chat).set({ visibility }).where(eq(chat.id, chatId));
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to update chat visibility by id"
    );
  }
}

export async function updateChatTitleById({
  chatId,
  title,
}: {
  chatId: string;
  title: string;
}) {
  try {
    return await db.update(chat).set({ title }).where(eq(chat.id, chatId));
  } catch (_error) {
    return;
  }
}

export async function getMessageCountByUserId({
  id,
  differenceInHours,
}: {
  id: string;
  differenceInHours: number;
}) {
  try {
    const cutoffTime = new Date(
      Date.now() - differenceInHours * 60 * 60 * 1000
    );

    const [stats] = await db
      .select({ count: count(message.id) })
      .from(message)
      .innerJoin(chat, eq(message.chatId, chat.id))
      .where(
        and(
          eq(chat.userId, id),
          gte(message.createdAt, cutoffTime),
          eq(message.role, "user")
        )
      )
      .execute();

    return stats?.count ?? 0;
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get message count by user id"
    );
  }
}

export async function createStreamId({
  streamId,
  chatId,
}: {
  streamId: string;
  chatId: string;
}) {
  try {
    await db
      .insert(stream)
      .values({ id: streamId, chatId, createdAt: new Date() });
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to create stream id"
    );
  }
}

export async function getStreamIdsByChatId({ chatId }: { chatId: string }) {
  try {
    const streamIds = await db
      .select({ id: stream.id })
      .from(stream)
      .where(eq(stream.chatId, chatId))
      .orderBy(asc(stream.createdAt))
      .execute();

    return streamIds.map(({ id }) => id);
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get stream ids by chat id"
    );
  }
}

export async function insertGeneratedFile(data: {
  userId: string;
  chatId?: string;
  runId: string;
  filename: string;
  mediaType: string;
  size: number;
  blobUrl: string;
}): Promise<GeneratedFileRow> {
  try {
    const [row] = await db
      .insert(generatedFile)
      .values(data)
      .returning()
      .execute();
    return row;
  } catch (error) {
    // Log the underlying postgres error so missing-table / FK / type errors
    // are debuggable in dev. The user-facing ChatbotError keeps the wire
    // format compatible with the existing client error mapping.
    console.error("insertGeneratedFile failed", {
      userId: data.userId,
      runId: data.runId,
      filename: data.filename,
      error: error instanceof Error ? error.message : String(error),
    });
    throw new ChatbotError(
      "bad_request:database",
      "Failed to insert generated file"
    );
  }
}

export async function getGeneratedFileById(
  id: string
): Promise<GeneratedFileRow | null> {
  try {
    const [row] = await db
      .select()
      .from(generatedFile)
      .where(eq(generatedFile.id, id))
      .execute();
    return row ?? null;
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get generated file"
    );
  }
}

export async function getExpiredGeneratedFiles({
  userId,
  retentionDays,
  retentionMaxFiles,
}: {
  userId: string;
  retentionDays: number;
  retentionMaxFiles: number;
}): Promise<GeneratedFileRow[]> {
  try {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);

    const stale = await db
      .select()
      .from(generatedFile)
      .where(
        and(
          eq(generatedFile.userId, userId),
          lt(generatedFile.createdAt, cutoff)
        )
      )
      .execute();

    const ranked = await db
      .select()
      .from(generatedFile)
      .where(eq(generatedFile.userId, userId))
      .orderBy(desc(generatedFile.createdAt))
      .execute();

    const overflow = ranked.slice(retentionMaxFiles);

    const combined = new Map<string, GeneratedFileRow>();
    for (const row of [...stale, ...overflow]) {
      combined.set(row.id, row);
    }
    return Array.from(combined.values());
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get expired generated files"
    );
  }
}

export async function deleteGeneratedFilesByIds(ids: string[]): Promise<void> {
  if (ids.length === 0) {
    return;
  }
  try {
    await db
      .delete(generatedFile)
      .where(inArray(generatedFile.id, ids))
      .execute();
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to delete generated files"
    );
  }
}

export async function getDistinctUserIdsWithGeneratedFiles(): Promise<
  string[]
> {
  try {
    const rows = await db
      .selectDistinct({ userId: generatedFile.userId })
      .from(generatedFile)
      .execute();
    return rows.map((r) => r.userId);
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get user ids with generated files"
    );
  }
}

// ─── Task queries ─────────────────────────────────────────────────────────────

export async function createTask(data: {
  userId: string;
  chatId?: string;
  parentTaskId?: string;
  triggerKind: Task["triggerKind"];
  scheduleId?: string;
  goal: string;
  channelId: string;
  maxCostUsdMicros?: number;
}): Promise<Task> {
  try {
    const [row] = await db.insert(task).values(data).returning().execute();
    return row;
  } catch (_error) {
    throw new ChatbotError("bad_request:database", "Failed to create task");
  }
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getTaskById(id: string): Promise<Task | null> {
  if (!UUID_REGEX.test(id)) {
    return null;
  }
  try {
    const [row] = await db.select().from(task).where(eq(task.id, id)).execute();
    return row ?? null;
  } catch (_error) {
    throw new ChatbotError("bad_request:database", "Failed to get task by id");
  }
}

export async function listTasksByUser({
  userId,
  limit = 20,
  offset = 0,
}: {
  userId: string;
  limit?: number;
  offset?: number;
}): Promise<Task[]> {
  try {
    return await db
      .select()
      .from(task)
      .where(eq(task.userId, userId))
      .orderBy(desc(task.createdAt))
      .limit(limit)
      .offset(offset)
      .execute();
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to list tasks by user"
    );
  }
}

export async function updateTaskStatus({
  id,
  status,
  error,
  inngestRunId,
  startedAt,
  completedAt,
}: {
  id: string;
  status: Task["status"];
  error?: string;
  inngestRunId?: string;
  startedAt?: Date;
  completedAt?: Date;
}): Promise<void> {
  try {
    await db
      .update(task)
      .set({
        status,
        ...(error === undefined ? {} : { error }),
        ...(inngestRunId === undefined ? {} : { inngestRunId }),
        ...(startedAt === undefined ? {} : { startedAt }),
        ...(completedAt === undefined ? {} : { completedAt }),
        updatedAt: new Date(),
      })
      .where(eq(task.id, id))
      .execute();
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to update task status"
    );
  }
}

export async function updateTaskPlan({
  id,
  plan,
  tier,
}: {
  id: string;
  plan: unknown;
  tier?: Task["tier"];
}): Promise<void> {
  try {
    await db
      .update(task)
      .set({
        plan,
        ...(tier === undefined ? {} : { tier }),
        updatedAt: new Date(),
      })
      .where(eq(task.id, id))
      .execute();
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to update task plan"
    );
  }
}

// ─── Task event queries ───────────────────────────────────────────────────────

export async function appendTaskEvent(data: {
  taskId: string;
  seq: number;
  kind: string;
  payload?: unknown;
}): Promise<void> {
  try {
    await db.insert(taskEvent).values(data).onConflictDoNothing().execute();
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to append task event"
    );
  }
}

export async function getTaskEventsSince(
  taskId: string,
  sinceSeq: number
): Promise<TaskEvent[]> {
  try {
    return await db
      .select()
      .from(taskEvent)
      .where(and(eq(taskEvent.taskId, taskId), gt(taskEvent.seq, sinceSeq)))
      .orderBy(asc(taskEvent.seq))
      .execute();
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get task events since seq"
    );
  }
}

// ─── Task step queries ────────────────────────────────────────────────────────

export async function createTaskStep(data: {
  taskId: string;
  nodeId: string;
  parentNodeId?: string;
  kind: TaskStep["kind"];
  toolId?: string;
  modelId?: string;
}): Promise<TaskStep> {
  try {
    const [row] = await db
      .insert(taskStep)
      .values(data)
      .onConflictDoNothing()
      .returning()
      .execute();
    return row;
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to create task step"
    );
  }
}

export async function getTaskStep(
  taskId: string,
  nodeId: string
): Promise<TaskStep | null> {
  try {
    const [row] = await db
      .select()
      .from(taskStep)
      .where(and(eq(taskStep.taskId, taskId), eq(taskStep.nodeId, nodeId)))
      .execute();
    return row ?? null;
  } catch (_error) {
    throw new ChatbotError("bad_request:database", "Failed to get task step");
  }
}

export async function markTaskStepRunning(
  taskId: string,
  nodeId: string
): Promise<void> {
  try {
    await db
      .update(taskStep)
      .set({
        status: "running",
        startedAt: new Date(),
        attemptCount: sql`${taskStep.attemptCount} + 1`,
      })
      .where(and(eq(taskStep.taskId, taskId), eq(taskStep.nodeId, nodeId)))
      .execute();
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to mark task step running"
    );
  }
}

export async function updateTaskStep({
  taskId,
  nodeId,
  status,
  output,
  error,
  tokensInput,
  tokensOutput,
  costUsdMicros,
  completedAt,
}: {
  taskId: string;
  nodeId: string;
  status: TaskStep["status"];
  output?: unknown;
  error?: string;
  tokensInput?: number;
  tokensOutput?: number;
  costUsdMicros?: number;
  completedAt?: Date;
}): Promise<void> {
  try {
    await db
      .update(taskStep)
      .set({
        status,
        ...(output === undefined ? {} : { output }),
        ...(error === undefined ? {} : { error }),
        ...(tokensInput === undefined ? {} : { tokensInput }),
        ...(tokensOutput === undefined ? {} : { tokensOutput }),
        ...(costUsdMicros === undefined ? {} : { costUsdMicros }),
        completedAt: completedAt ?? new Date(),
      })
      .where(and(eq(taskStep.taskId, taskId), eq(taskStep.nodeId, nodeId)))
      .execute();
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to update task step"
    );
  }
}

/**
 * Atomically increment usage counters on a `task_step` row. Used by
 * `recordModelUsage` (lib/agents/usage-tracker.ts). Unlike `updateTaskStep`
 * which overwrites, this adds — a single step may make many model calls.
 */
export async function bumpTaskStepUsage({
  taskId,
  nodeId,
  tokensInput,
  tokensOutput,
  costUsdMicros,
}: {
  taskId: string;
  nodeId: string;
  tokensInput: number;
  tokensOutput: number;
  costUsdMicros: number;
}): Promise<void> {
  try {
    await db
      .update(taskStep)
      .set({
        tokensInput: sql`${taskStep.tokensInput} + ${tokensInput}`,
        tokensOutput: sql`${taskStep.tokensOutput} + ${tokensOutput}`,
        costUsdMicros: sql`${taskStep.costUsdMicros} + ${costUsdMicros}`,
      })
      .where(and(eq(taskStep.taskId, taskId), eq(taskStep.nodeId, nodeId)))
      .execute();
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to bump task step usage"
    );
  }
}

/**
 * Atomically increment usage counters on a `task` row. See `bumpTaskStepUsage`.
 */
export async function bumpTaskUsage({
  taskId,
  tokensInput,
  tokensOutput,
  costUsdMicros,
}: {
  taskId: string;
  tokensInput: number;
  tokensOutput: number;
  costUsdMicros: number;
}): Promise<void> {
  try {
    await db
      .update(task)
      .set({
        tokensInput: sql`${task.tokensInput} + ${tokensInput}`,
        tokensOutput: sql`${task.tokensOutput} + ${tokensOutput}`,
        costUsdMicros: sql`${task.costUsdMicros} + ${costUsdMicros}`,
        updatedAt: new Date(),
      })
      .where(eq(task.id, taskId))
      .execute();
  } catch (_error) {
    throw new ChatbotError("bad_request:database", "Failed to bump task usage");
  }
}

// ─── Task schedule queries ────────────────────────────────────────────────────

export async function createTaskSchedule(data: {
  userId: string;
  name: string;
  goal: string;
  kind: TaskSchedule["kind"];
  cronExpr?: string;
  runAt?: Date;
  timezone?: string;
}): Promise<TaskSchedule> {
  try {
    const [row] = await db
      .insert(taskSchedule)
      .values(data)
      .returning()
      .execute();
    return row;
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to create task schedule"
    );
  }
}

export async function listSchedulesByUser(
  userId: string
): Promise<TaskSchedule[]> {
  try {
    return await db
      .select()
      .from(taskSchedule)
      .where(eq(taskSchedule.userId, userId))
      .orderBy(desc(taskSchedule.createdAt))
      .execute();
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to list schedules by user"
    );
  }
}

export async function getScheduleById(
  id: string
): Promise<TaskSchedule | null> {
  try {
    const [row] = await db
      .select()
      .from(taskSchedule)
      .where(eq(taskSchedule.id, id))
      .execute();
    return row ?? null;
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get schedule by id"
    );
  }
}

export async function updateSchedule({
  id,
  ...updates
}: {
  id: string;
  name?: string;
  goal?: string;
  cronExpr?: string;
  runAt?: Date;
  timezone?: string;
  enabled?: boolean;
  lastRunAt?: Date;
  lastTaskId?: string;
}): Promise<void> {
  try {
    await db
      .update(taskSchedule)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(taskSchedule.id, id))
      .execute();
  } catch (_error) {
    throw new ChatbotError("bad_request:database", "Failed to update schedule");
  }
}

export async function deleteSchedule(id: string): Promise<void> {
  try {
    await db.delete(taskSchedule).where(eq(taskSchedule.id, id)).execute();
  } catch (_error) {
    throw new ChatbotError("bad_request:database", "Failed to delete schedule");
  }
}

export async function getDueSchedules(now: Date): Promise<TaskSchedule[]> {
  try {
    return await db
      .select()
      .from(taskSchedule)
      .where(
        and(
          eq(taskSchedule.enabled, true),
          // Both one-shot (runAt <= now) and cron (processed by caller with cronExpr)
          // are returned; caller filters by kind.
          sql`("runAt" IS NOT NULL AND "runAt" <= ${now} OR "cronExpr" IS NOT NULL)`
        )
      )
      .execute();
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get due schedules"
    );
  }
}

// ─── Task audit queries ───────────────────────────────────────────────────────

export async function appendTaskAudit(data: {
  taskId: string;
  actorUserId?: string;
  kind: TaskAudit["kind"];
  payload?: unknown;
}): Promise<void> {
  try {
    await db.insert(taskAudit).values(data).execute();
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to append task audit"
    );
  }
}

// ─── Cost cap helpers ─────────────────────────────────────────────────────────

export async function sumUserDailyCostMicros(
  userId: string,
  day: Date
): Promise<number> {
  try {
    const dayStart = new Date(day);
    dayStart.setUTCHours(0, 0, 0, 0);
    const dayEnd = new Date(dayStart);
    dayEnd.setUTCDate(dayStart.getUTCDate() + 1);

    const [result] = await db
      .select({ total: sum(task.costUsdMicros) })
      .from(task)
      .where(
        and(
          eq(task.userId, userId),
          gte(task.createdAt, dayStart),
          lt(task.createdAt, dayEnd)
        )
      )
      .execute();

    return Number(result?.total ?? 0);
  } catch (_error) {
    throw new ChatbotError(
      "bad_request:database",
      "Failed to sum user daily cost micros"
    );
  }
}
