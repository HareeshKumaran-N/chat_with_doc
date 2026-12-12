'use client';

import { useAuth } from '@clerk/nextjs';
import type { chatMessageSchema, citationSchema, conversationSchema } from '@virallens/shared/api';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Bubble, Message as ChatMessage } from '@/components/ui/message';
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

    function refreshSources() {
      setSource(undefined);

      // Refresh the displayed transcript after an access change.
      void (async () => {
        try {
          const token = await getToken();

          if (!token || !active || cancelled) return;

          const history = await getChatMessages(token, active);

          if (cancelled) return;

          setMessages(history.messages);

          setHistoryCursor(history.nextCursor);
        } catch {
          if (!cancelled) {
            setMessages([]);

            setFailure('Could not refresh the conversation after the document changed.');
          }
        }
      })();
    }

    window.addEventListener('virallens:document-access-changed', refreshSources);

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

      window.removeEventListener('virallens:document-access-changed', refreshSources);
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
    <section className="workspace-panel min-w-0 overflow-hidden" aria-labelledby="chat-heading">
      <header className="flex items-center justify-between gap-3 border-b border-border px-5 py-4 sm:px-6 sm:py-5">
        <div className="min-w-0">
          <h2 id="chat-heading" className="text-lg font-semibold tracking-[-.025em]">Chat</h2>
          <p className="mt-0.5 truncate text-sm text-muted-foreground">{conversations.find((chat) => chat.id === active)?.title ?? 'Ask your documents'}</p>
        </div>
        <Button className="shrink-0" variant="outline" disabled={busy} onClick={() => void run(async () => {
          const created = await createChat(await token());

          setConversations((current) => [created, ...current.filter((chat) => chat.id !== created.id)]);

          open(created.id);
        })}><span aria-hidden="true" className="mr-1 text-base leading-none text-primary">+</span> New chat</Button>
      </header>
      <div className="grid sm:min-h-[33.5rem] xl:grid-cols-[11.5rem_minmax(0,1fr)]">
        <nav aria-label="Conversations" className="flex max-w-full gap-1 overflow-x-auto border-b border-border bg-[#f8faff] px-3 py-2.5 xl:block xl:min-w-0 xl:space-y-1 xl:border-r xl:border-b-0 xl:px-3 xl:py-4">
          <p className="px-2 py-2 text-xs font-semibold text-muted-foreground xl:mb-1">Conversations</p>
          {!conversations.length && <p className="hidden px-2 py-1 text-sm text-muted-foreground xl:block">No conversations yet.</p>}
          {conversations.map((chat) => (
            <button key={chat.id} type="button" onClick={() => open(chat.id)} disabled={busy}
              aria-current={chat.id === active ? 'true' : undefined}
              className="block max-w-48 shrink-0 truncate rounded-lg px-3 py-2 text-left text-sm text-muted-foreground hover:bg-muted focus-visible:outline-primary aria-current:bg-[#e9efff] aria-current:font-semibold aria-current:text-[#204ab5] xl:w-full">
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
        <div className="flex min-w-0 flex-col">
          <div className="flex flex-1 flex-col px-5 pt-5 sm:px-7">
            {loading && <p role="status" className="text-sm text-muted-foreground">Loading conversation…</p>}
            {active && historyCursor && (
              <Button variant="outline" disabled={busy || loading} onClick={() => void run(async () => {
                const page = await getChatMessages(await token(), active, historyCursor);

                setMessages((current) => [...page.messages, ...current]);

                setHistoryCursor(page.nextCursor);
              })}>Earlier messages</Button>
            )}
            <ul aria-label="Chat messages" className="space-y-4">
              {messages.map((message) => (
                <li key={message.id}>
                  <ChatMessage align={message.role === 'user' ? 'end' : 'start'}>
                    <Bubble variant={message.role === 'user' ? 'tinted' : 'outline'}>
                      <p className="mb-1 text-xs font-semibold text-muted-foreground">{message.role === 'user' ? 'You' : 'ViralLens'}</p>
                      <p className="whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed">{message.content}</p>
                      {!!message.citations.length && (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {message.citations.map((citation) => (
                            <Button key={citation.number} className="h-auto max-w-full whitespace-normal py-1.5 text-xs" variant="outline" onClick={() => setSource(citation)}>
                              [{citation.number}] {citation.name} · {locator(citation)}
                            </Button>
                          ))}
                        </div>
                      )}
                    </Bubble>
                  </ChatMessage>
                </li>
              ))}
            </ul>
            {!loading && !messages.length && (
              <div className="mx-auto flex min-h-52 flex-1 flex-col items-center justify-center px-1 py-8 text-center sm:py-12">
                <span className="chat-emblem" aria-hidden="true">✦</span>
                <h3 className="mt-4 text-2xl font-semibold tracking-[-.04em] sm:text-[1.7rem]">{active ? 'What would you like to find?' : 'Find answers in your files.'}</h3>
                <p className="mt-2 max-w-[33ch] text-sm leading-relaxed text-muted-foreground">
                  {active ? 'Ask a question about your ready documents.' : 'Start a chat to ask a question and see the evidence behind the answer.'}
                </p>
              </div>
            )}
            {source && (
              <aside aria-label="Citation evidence" className="mt-4 rounded-2xl border border-border bg-[#f5f8ff] p-4">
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
          </div>
          <div className="px-5 pt-4 pb-5 sm:px-7 sm:pb-6">
            {active ? (
              <form onSubmit={submit} className="flex items-end gap-2 rounded-2xl border border-border bg-[#f8faff] p-2 focus-within:border-[#93acf2]">
                <label htmlFor="chat-question" className="sr-only">Ask a question</label>
                <textarea id="chat-question" value={question} maxLength={400} rows={2}
                  onChange={(event) => setQuestion(event.target.value)} disabled={busy || loading}
                  placeholder="Ask a question about your documents…"
                  className="min-w-0 flex-1 resize-none rounded-xl bg-transparent px-2.5 py-2 text-base leading-relaxed focus-visible:outline-primary sm:text-sm" />
                <Button type="submit" className="shrink-0 px-3" aria-label="Send question" disabled={busy || loading || !question.trim()}>Send <span className="ml-1" aria-hidden="true">↑</span></Button>
              </form>
            ) : null}
            {busy && <p role="status" className="mt-2 text-sm text-muted-foreground">Working…</p>}
            {failure && <p role="alert" className="mt-2 text-sm text-destructive">{failure}</p>}
          </div>
        </div>
      </div>
    </section>
  );
}
