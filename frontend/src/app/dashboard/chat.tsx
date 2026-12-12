'use client';

import { useAuth } from '@clerk/nextjs';
import type { chatMessageSchema, citationSchema, conversationSchema } from '@virallens/shared/api';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { z } from 'zod';
import { Button } from '@/components/ui/button';
import { createChat, DocumentRequestError, downloadSource, getChatMessages, listChats, sendChatQuestion } from '@/lib/api';

type Conversation = z.infer<typeof conversationSchema>;
type Message = z.infer<typeof chatMessageSchema>;
type Citation = z.infer<typeof citationSchema>;

function locator({ source }: Citation) {
  if (source.kind === 'page') return `Page ${source.pageNumber}`;

  return source.lineStart === source.lineEnd ? `Line ${source.lineStart}` : `Lines ${source.lineStart}–${source.lineEnd}`;
}

export function ChatWorkspace() {
  const { userId, getToken } = useAuth();

  if (!userId) return null;

  return <Chat key={userId} getToken={getToken} />;
}

function Chat({ getToken }: { getToken: () => Promise<string | null> }) {
  const [conversations, setConversations] = useState<Conversation[]>([]);

  const [chatCursor, setChatCursor] = useState<string | null>(null);

  const [active, setActive] = useState<string>();

  const [messages, setMessages] = useState<Message[]>([]);

  const [historyCursor, setHistoryCursor] = useState<string | null>(null);

  const [question, setQuestion] = useState('');

  const [busy, setBusy] = useState(false);

  const [loadedChat, setLoadedChat] = useState<string>();

  const [failure, setFailure] = useState('');

  const [source, setSource] = useState<Citation>();

  const [downloading, setDownloading] = useState(false);

  const retry = useRef<{ id: string; chatId: string; question: string } | null>(null);

  const loading = Boolean(active && loadedChat !== active);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const token = await getToken();

        if (!token || cancelled) return;

        const list = await listChats(token);

        if (cancelled) return;

        setConversations((current) => [...new Map([...current, ...list.conversations].map((chat) => [chat.id, chat])).values()]);

        setChatCursor(list.nextCursor);

        setActive((current) => current ?? list.conversations[0]?.id);
      } catch {
        if (!cancelled) setFailure('Could not load your chats.');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [getToken]);

  useEffect(() => {
    if (!active) return;

    let cancelled = false;

    void (async () => {
      try {
        const token = await getToken();

        if (!token || cancelled) return;

        const history = await getChatMessages(token, active);

        if (cancelled) return;

        setMessages(history.messages);

        setHistoryCursor(history.nextCursor);
      } catch {
        if (!cancelled) setFailure('Could not load this conversation.');
      } finally {
        if (!cancelled) setLoadedChat(active);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [active, getToken]);

  function open(chatId: string) {
    if (chatId === active) return;

    setFailure('');

    setSource(undefined);

    setMessages([]);

    setHistoryCursor(null);

    setQuestion('');

    setLoadedChat(undefined);

    setActive(chatId);
  }

  async function token() {
    const value = await getToken();

    if (!value) throw new Error('Sign in to continue.');

    return value;
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);

    setFailure('');

    try {
      await action();
    } catch (error) {
      if (error instanceof DocumentRequestError && error.code === 'CHAT_BUSY' && error.retryAfter) {
        setFailure(`Chat is temporarily limited. Try again in ${error.retryAfter} seconds.`);
      } else {
        setFailure(error instanceof Error ? error.message : 'Chat could not complete the request.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const text = question.trim();

    if (!active || busy || loading || !text) return;

    if (retry.current?.chatId !== active || retry.current.question !== text) {
      retry.current = { chatId: active, question: text, id: crypto.randomUUID() };
    }

    const requestId = retry.current.id;

    await run(async () => {
      const turn = await sendChatQuestion(await token(), active, text, requestId);

      setMessages((current) => [...new Map([...current, turn.user, turn.assistant].map((row) => [row.id, row])).values()]);

      setConversations((current) => current.map((chat) => chat.id === active && chat.title === 'New chat'
        ? { ...chat, title: Array.from(text).slice(0, 80).join('') } : chat));

      setQuestion('');

      retry.current = null;
    });
  }

  return (
    <section className="mt-12" aria-labelledby="chat-heading">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 id="chat-heading" className="text-xl font-semibold">Chat with your documents</h2>
        <Button variant="outline" disabled={busy} onClick={() => void run(async () => {
          const created = await createChat(await token());

          setConversations((current) => [created, ...current.filter((chat) => chat.id !== created.id)]);

          open(created.id);
        })}>New chat</Button>
      </div>
      <div className="grid gap-4 rounded-lg border p-4 sm:grid-cols-[11rem_minmax(0,1fr)]">
        <nav aria-label="Conversations" className="space-y-1">
          {conversations.map((chat) => (
            <button key={chat.id} type="button" onClick={() => open(chat.id)} disabled={busy}
              aria-current={chat.id === active ? 'true' : undefined}
              className="block w-full truncate rounded-md px-3 py-2 text-left text-sm hover:bg-muted aria-current:bg-muted aria-current:font-semibold">
              {chat.title}
            </button>
          ))}
          {chatCursor && (
            <Button variant="outline" disabled={busy} onClick={() => void run(async () => {
              const page = await listChats(await token(), chatCursor);

              setConversations((current) => [...new Map([...current, ...page.conversations].map((chat) => [chat.id, chat])).values()]);

              setChatCursor(page.nextCursor);
            })}>More chats</Button>
          )}
        </nav>
        <div className="min-w-0 space-y-4">
          {loading && <p role="status" className="text-sm text-muted-foreground">Loading conversation…</p>}
          {active && historyCursor && (
            <Button variant="outline" disabled={busy || loading} onClick={() => void run(async () => {
              const page = await getChatMessages(await token(), active, historyCursor);

              setMessages((current) => [...page.messages, ...current]);

              setHistoryCursor(page.nextCursor);
            })}>Earlier messages</Button>
          )}
          <ul aria-label="Chat messages" className="space-y-3">
            {messages.map((message) => (
              <li key={message.id} className={message.role === 'user' ? 'ml-6 rounded-md bg-muted p-3' : 'mr-6 rounded-md border p-3'}>
                <p className="mb-1 text-xs font-semibold text-muted-foreground">{message.role === 'user' ? 'You' : 'ViralLens'}</p>
                <p className="whitespace-pre-wrap break-words text-sm">{message.content}</p>
                {!!message.citations.length && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {message.citations.map((citation) => (
                      <Button key={citation.number} className="h-auto max-w-full whitespace-normal py-1.5 text-xs" variant="outline" onClick={() => setSource(citation)}>
                        [{citation.number}] {citation.name} · {locator(citation)}
                      </Button>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
          {source && (
            <aside aria-label="Citation evidence" className="rounded-md border bg-muted/40 p-3">
              <div className="flex items-start justify-between gap-2">
                <p className="break-words text-sm font-semibold">{source.name} · {locator(source)}</p>
                <Button className="h-8 text-xs" variant="outline" onClick={() => setSource(undefined)}>Close</Button>
              </div>
              <blockquote className="my-2 whitespace-pre-wrap break-words text-sm">{source.quote}</blockquote>
              <Button className="h-8 text-xs" variant="outline" disabled={downloading} onClick={async () => {
                setDownloading(true);

                setFailure('');

                try {
                  await downloadSource(await token(), source.documentId, source.versionId);
                } catch (error) {
                  setFailure(error instanceof Error ? error.message : 'The original is unavailable.');
                } finally {
                  setDownloading(false);
                }
              }}>Download original</Button>
            </aside>
          )}
          {active ? (
            <form onSubmit={submit} className="space-y-2">
              <label htmlFor="chat-question" className="text-sm font-medium">Ask a question</label>
              <textarea id="chat-question" value={question} maxLength={400} rows={2}
                onChange={(event) => setQuestion(event.target.value)} disabled={busy || loading}
                className="w-full rounded-md border bg-background px-3 py-2 text-sm" />
              <Button type="submit" disabled={busy || loading || !question.trim()}>Send question</Button>
            </form>
          ) : <p className="text-sm text-muted-foreground">Start a chat to ask about your indexed documents.</p>}
          {busy && <p role="status" className="text-sm text-muted-foreground">Working…</p>}
          {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}
        </div>
      </div>
    </section>
  );
}
