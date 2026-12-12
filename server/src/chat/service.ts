import { chatMessageSchema, chatTurnResultSchema, conversationSchema } from '@virallens/shared/api';
import type { chatTurnSchema } from '@virallens/shared/api';
import { ObjectId } from 'mongodb';
import type { ClientSession, Db, MongoClient } from 'mongodb';
import type { ConversationRecord, DocumentRecord, MessageRecord, VersionRecord } from '../db/models.ts';
import type { createOriginalStorage } from '../documents/storage.ts';
import { ApiError } from '../http-errors.ts';
import { CapacityDelay } from '../knowledge/errors.ts';
import type { KnowledgeRetrieval } from '../knowledge/search.ts';
import { chatBusy } from './model.ts';
import type { ChatModel, ModelAnswer, ModelEvidence } from './model.ts';

type EvidenceHit = Awaited<ReturnType<KnowledgeRetrieval>>['matches'][number];
type Citation = MessageRecord['citations'][number];
type Location = Pick<Citation, 'documentId' | 'versionId'>;

const abstention = { content: 'I couldn’t find enough evidence in your active documents to answer that question.', status: 'abstained' as const, citations: [] };

const notFound = () => new ApiError(404, 'NOT_FOUND', 'Chat or source not found.');

function conversationDto(row: ConversationRecord) {
  return conversationSchema.parse({ id: row._id.toHexString(), title: row.title, updatedAt: row.updatedAt.toISOString() });
}

const locationKey = ({ documentId, versionId }: Location) => `${documentId}/${versionId}`;

function messageDto(row: MessageRecord, active: Set<string>) {
  if (row.invalidatedAt || row.citations.some((citation) => !active.has(locationKey(citation)))) {
    return chatMessageSchema.parse({
      id: row._id.toHexString(), role: row.role, status: 'invalidated',
      content: 'A source for this answer is no longer available.', citations: [],
    });
  }

  return chatMessageSchema.parse({
    id: row._id.toHexString(), role: row.role, content: row.content, status: row.status,
    citations: row.citations.map(({ number, documentId, versionId, name, source, quote }) =>
      ({ number, documentId: documentId.toHexString(), versionId: versionId.toHexString(), name, source, quote })),
  });
}

export function groundedAnswer(result: ModelAnswer | null, supplied: ModelEvidence[], hits: Map<string, EvidenceHit>) {
  if (result?.status !== 'answered' || !result.claims.length || result.claims.length > 6) return abstention;

  const evidence = new Map(supplied.map((item) => [item.id, item.text]));

  const citations: Citation[] = [];

  const content: string[] = [];

  for (const claim of result.claims) {
    const text = claim.text.trim();

    if (!text || text.length > 600 || /\[\d+\]/.test(text) || !claim.support.length || claim.support.length > 3) return abstention;

    const numbers = new Set<number>();

    for (const support of claim.support) {
      const hit = hits.get(support.id);

      const quote = support.quote.trim();

      if (!hit || quote.length < 4 || quote.length > 400 || !evidence.get(support.id)?.includes(quote)) return abstention;

      const previous = citations.find((item) => item.extractionId.equals(hit.extractionId) && item.blockId === hit.blockId && item.quote === quote);

      const number = previous?.number ?? citations.length + 1;

      if (!previous) {
        citations.push({
          number, name: hit.name, quote, source: hit.source, blockId: hit.blockId,
          extractionId: new ObjectId(hit.extractionId), documentId: new ObjectId(hit.documentId), versionId: new ObjectId(hit.versionId),
        });
      }

      numbers.add(number);
    }

    content.push(`${text} ${[...numbers].map((number) => `[${number}]`).join(' ')}`);
  }

  return { content: content.join('\n\n'), status: 'complete' as const, citations };
}

export function createChatsService({ client, db, retrieve, model, reserve, readOriginal }: {
  client: MongoClient; db: Db; retrieve: KnowledgeRetrieval; model: ChatModel; reserve: (userId: string) => Promise<void>;
  readOriginal: ReturnType<typeof createOriginalStorage>['read'];
}) {
  const conversations = db.collection<ConversationRecord>('conversations');

  const messages = db.collection<MessageRecord>('messages');

  const documents = db.collection<DocumentRecord>('documents');

  const versions = db.collection<VersionRecord>('document_versions');

  async function findActiveSourceVersions(userId: string, locations: Location[], session?: ClientSession) {
    if (!locations.length) return new Set<string>();

    const docs = await documents.find({
      userId, lifecycle: 'ACTIVE', _id: { $in: locations.map((location) => location.documentId) },
    }, { session }).toArray();

    const ids = docs.flatMap((doc) => doc.activeVersionId ?? []);

    const ready = await versions.find({ userId, status: 'READY', _id: { $in: ids } }, { session }).toArray();

    const owner = new Map(docs.map((doc) => [doc._id.toHexString(), doc.activeVersionId]));

    return new Set(ready.filter((row) => owner.get(row.documentId.toHexString())?.equals(row._id))
      .map((row) => locationKey({ documentId: row.documentId, versionId: row._id })));
  }

  async function requireOwnedConversation(userId: string, id: string) {
    const conversation = await conversations.findOne({ userId, _id: new ObjectId(id) });

    if (!conversation) throw notFound();

    return conversation;
  }

  async function create(userId: string) {
    const now = new Date();

    const row: ConversationRecord = { _id: new ObjectId(), userId, title: 'New chat', revision: 0, createdAt: now, updatedAt: now };

    await conversations.insertOne(row);

    return conversationDto(row);
  }

  async function list(userId: string, cursor?: string) {
    const rows = await conversations.find({ userId, ...(cursor && { _id: { $lt: new ObjectId(cursor) } }) })
      .sort({ _id: -1 }).limit(21).toArray();

    return { conversations: rows.slice(0, 20).map(conversationDto), nextCursor: rows.length > 20 ? rows[19]._id.toHexString() : null };
  }

  async function history(userId: string, id: string, cursor?: string) {
    const { _id: conversationId } = await requireOwnedConversation(userId, id);

    const scope = { userId, conversationId };

    const before = cursor ? await messages.findOne({ ...scope, _id: new ObjectId(cursor) }) : null;

    if (cursor && !before) throw notFound();

    const rows = await messages.find({ ...scope, ...(before && { ordinal: { $lt: before.ordinal } }) })
      .sort({ ordinal: -1 }).limit(21).toArray();

    const page = rows.slice(0, 20);

    const active = await findActiveSourceVersions(userId, page.flatMap((row) => row.citations));

    return { messages: page.reverse().map((row) => messageDto(row, active)), nextCursor: rows.length > 20 ? rows[19]._id.toHexString() : null };
  }

  async function send(userId: string, id: string, { question, requestId }: ReturnType<typeof chatTurnSchema.parse>) {
    const conversation = await requireOwnedConversation(userId, id);

    const scope = { userId, conversationId: conversation._id };

    // A retried request can return the original turn without calling the provider again.
    async function findSavedTurn() {
      const previous = await messages.find({ ...scope, requestId }).toArray();

      const user = previous.find((row) => row.role === 'user');

      const assistant = previous.find((row) => row.role === 'assistant');

      if (!user || !assistant) return null;

      if (user.content !== question) throw new ApiError(409, 'CONFLICT', 'This request ID belongs to another question.');

      const active = await findActiveSourceVersions(userId, assistant.citations);

      return chatTurnResultSchema.parse({ user: messageDto(user, active), assistant: messageDto(assistant, active) });
    }

    const existing = await findSavedTurn();

    if (existing) return existing;

    let answer: Pick<MessageRecord, 'content' | 'status' | 'citations'> = abstention;

    let suppliedLocations: Location[] = [];

    try {
      await reserve(userId);

      const previous = await messages.find({ ...scope, role: 'user', invalidatedAt: { $exists: false } })
        .sort({ ordinal: -1 }).limit(3).toArray();

      const query = previous.length ? await model.rewrite(question, previous.reverse().map((row) => row.content)) : question;

      const { matches } = await retrieve(userId, query);

      if (matches.length) {
        const firstByDocument = new Map<string, EvidenceHit>();

        for (const hit of matches) {
          if (!firstByDocument.has(hit.documentId)) firstByDocument.set(hit.documentId, hit);
        }

        const ordered = [...new Set([...firstByDocument.values(), ...matches])];

        const byId = new Map(ordered.map((hit, index) => [`E${index + 1}`, hit]));

        const output = await model.answer(question, query, [...byId].map(([key, hit]) =>
          ({ id: key, text: hit.text, name: hit.name })));

        suppliedLocations = output.supplied.flatMap(({ id: key }) => {
          const hit = byId.get(key);

          return hit ? [{ documentId: new ObjectId(hit.documentId), versionId: new ObjectId(hit.versionId) }] : [];
        });

        answer = groundedAnswer(output.result, output.supplied, byId);
      }
    } catch (error) {
      if (error instanceof CapacityDelay) throw chatBusy(error);

      if (error instanceof ApiError && error.code === 'SEARCH_BUSY') {
        throw new ApiError(429, 'CHAT_BUSY', error.message, error.retryAfterSeconds);
      }

      if (error instanceof ApiError && error.code === 'SEARCH_UNAVAILABLE') {
        throw new ApiError(503, 'CHAT_UNAVAILABLE', 'Chat could not retrieve evidence. Try again later.');
      }

      throw error;
    }

    await client.withSession((session) => session.withTransaction(async () => {
      const now = new Date();

      const changed = await conversations.updateOne({ userId, _id: conversation._id, revision: conversation.revision }, {
        $inc: { revision: 1 },
        $set: { updatedAt: now, ...(conversation.revision === 0 && { title: Array.from(question).slice(0, 80).join('') }) },
      }, { session });

      if (!changed.matchedCount) return;

      const active = await findActiveSourceVersions(userId, suppliedLocations, session);

      let checked = suppliedLocations.every((source) => active.has(locationKey(source))) ? answer : abstention;

      if (checked.citations.length) {
        const sources = [...new Map(suppliedLocations.map((source) => [locationKey(source), source])).values()];

        // A source transition must conflict with an in-flight answer transaction.
        const fenced = await documents.updateMany({
          userId, lifecycle: 'ACTIVE',
          $or: sources.map(({ documentId, versionId }) => ({ _id: documentId, activeVersionId: versionId })),
        }, { $inc: { evidenceRevision: 1 } }, { session });

        if (fenced.matchedCount !== sources.length) checked = abstention;
      }

      const shared = { ...scope, requestId, createdAt: now, updatedAt: now };

      await messages.insertMany([
        { ...shared, _id: new ObjectId(), ordinal: conversation.revision * 2, role: 'user', content: question, status: 'complete', citations: [] },
        { ...shared, _id: new ObjectId(), ordinal: conversation.revision * 2 + 1, role: 'assistant', ...checked },
      ], { session });
    }));

    const saved = await findSavedTurn();

    if (!saved) throw new ApiError(409, 'CONFLICT', 'The conversation changed. Send your question again.');

    return saved;
  }

  async function original(userId: string, documentId: string, versionId: string) {
    const location = { documentId: new ObjectId(documentId), versionId: new ObjectId(versionId) };

    const active = () => findActiveSourceVersions(userId, [location]).then((ids) => ids.has(locationKey(location)));

    if (!await active()) throw notFound();

    const version = await versions.findOne({ userId, _id: location.versionId, documentId: location.documentId, status: 'READY' });

    if (!version) throw notFound();

    const stored = await readOriginal(version, true).catch(() => {
      throw new ApiError(503, 'STORAGE_UNAVAILABLE', 'The original is temporarily unavailable.');
    });

    // The source can become unavailable while storage is returning its bytes.
    if (stored.outcome !== 'verified' || !stored.bytes || !await active()) throw notFound();

    return { bytes: stored.bytes, filename: version.originalFilename };
  }

  return { create, list, history, send, original };
}

export type ChatsService = ReturnType<typeof createChatsService>;
