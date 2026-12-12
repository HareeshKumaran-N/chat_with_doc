'use client';

import { useAuth } from '@clerk/nextjs';
import { MessageScroller } from '@shadcn/react/message-scroller';
import type { chatMessageSchema, citationSchema, conversationSchema } from '@virallens/shared/api';
import { ArrowDown, ArrowUp, Download, FileText, Plus, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Bubble, Message as ChatMessage } from '@/components/ui/message';
import { createChat, DocumentRequestError, downloadSource, getChatMessages, listChats, sendChatQuestion } from '@/lib/api';

type Conversation = z.infer<typeof conversationSchema>;
type Message = z.infer<typeof chatMessageSchema>;
type Citation = z.infer<typeof citationSchema>;

function sourcesByFile(citations: Citation[]) {
  const sources = new Map<string, Citation[]>();

  for (const citation of citations) {
    const key = `${citation.documentId}:${citation.versionId}`;

    const group = sources.get(key);

    if (group) group.push(citation);
    else sources.set(key, [citation]);
  }

  return [...sources.values()];
}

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

  const [source, setSource] = useState<Citation[]>();

  const [pendingQuestion, setPendingQuestion] = useState<string>();

  const [streamedText, setStreamedText] = useState('');

  const [downloading, setDownloading] = useState(false);

  const retry = useRef<{ id: string; chatId: string; question: string } | null>(null);

  const accessRevision = useRef(0);

  const transcript = useRef<HTMLDivElement>(null);

  const followLatest = useRef(true);

  const selectedFile = source?.[0];

  const loading = Boolean(active && loadedChat !== active);

  useLayoutEffect(() => {
    const viewport = transcript.current;

    // Grow the visible reply with the stream unless the reader scrolls back.
    if (viewport && followLatest.current) viewport.scrollTop = viewport.scrollHeight;
  }, [active, loading, messages, pendingQuestion, streamedText]);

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
      } catch (error) {
        if (!cancelled) setFailure(error instanceof DocumentRequestError ? error.message : 'Could not load your chats.');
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
      accessRevision.current += 1;

      setSource(undefined);

      setStreamedText('');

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
      } catch (error) {
        if (!cancelled) setFailure(error instanceof DocumentRequestError ? error.message : 'Could not load this conversation.');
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

    followLatest.current = true;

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

    const sourceRevision = accessRevision.current;

    followLatest.current = true;

    setPendingQuestion(text);

    await run(async () => {
      const authToken = await token();

      const turn = await sendChatQuestion(authToken, active, text, requestId, (chunk) => {
        if (accessRevision.current === sourceRevision) setStreamedText((current) => current + chunk);
      });

      if (accessRevision.current === sourceRevision) {
        setMessages((current) => [...new Map([...current, turn.user, turn.assistant].map((row) => [row.id, row])).values()]);
      } else {
        const history = await getChatMessages(authToken, active);

        setMessages(history.messages);

        setHistoryCursor(history.nextCursor);
      }

      setConversations((current) => current.map((chat) => chat.id === active && chat.title === 'New chat'
        ? { ...chat, title: Array.from(text).slice(0, 80).join('') } : chat));

      setQuestion('');

      retry.current = null;
    });

    setPendingQuestion(undefined);

    setStreamedText('');
  }

  return (
    <section className="workspace-panel grid h-[clamp(28rem,72dvh,46rem)] min-w-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden" aria-labelledby="chat-heading">
      <header className="flex items-center justify-between gap-3 border-b border-border px-5 py-4 sm:px-6 sm:py-5">
        <div className="min-w-0">
          <h2 id="chat-heading" className="text-lg font-semibold tracking-tight">Chat</h2>
          <p className="mt-0.5 truncate text-sm text-muted-foreground">{conversations.find((chat) => chat.id === active)?.title ?? 'Ask your documents'}</p>
        </div>
        <Button className="shrink-0" variant="outline" disabled={busy} onClick={() => void run(async () => {
          const created = await createChat(await token());

          setConversations((current) => [created, ...current.filter((chat) => chat.id !== created.id)]);

          open(created.id);
        })}><Plus aria-hidden="true" className="mr-2 size-4" /> New chat</Button>
      </header>
      <div className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] xl:grid-cols-[11.5rem_minmax(0,1fr)] xl:grid-rows-1">
        <nav aria-label="Conversations" className="flex max-w-full items-center gap-2 overflow-x-auto border-b border-border bg-muted px-3 py-2.5 xl:flex-col xl:items-stretch xl:min-w-0 xl:overflow-y-auto xl:border-r xl:border-b-0 xl:py-4">
          <p className="px-2 py-2 text-xs font-semibold text-muted-foreground xl:mb-1">Conversations</p>
          {!conversations.length && <p className="hidden px-2 py-1 text-sm text-muted-foreground xl:block">No conversations yet.</p>}
          {conversations.map((chat) => (
            <Button key={chat.id} type="button" variant="outline" title={chat.title} onClick={() => open(chat.id)} disabled={busy}
              aria-current={chat.id === active ? 'true' : undefined}
              className="max-w-48 shrink-0 justify-start rounded-lg px-3 text-left font-normal hover:border-primary hover:bg-accent hover:text-accent-foreground focus-visible:outline-offset-1 aria-current:border-primary aria-current:bg-accent aria-current:font-semibold aria-current:text-accent-foreground xl:w-full">
              <span className="truncate">{chat.title}</span>
            </Button>
          ))}
          {chatCursor && (
            <Button variant="outline" disabled={busy} onClick={() => void run(async () => {
              const page = await listChats(await token(), chatCursor);

              setConversations((current) => [...new Map([...current, ...page.conversations].map((chat) => [chat.id, chat])).values()]);

              setChatCursor(page.nextCursor);
            })}>More chats</Button>
          )}
        </nav>
        <div className="flex min-h-0 min-w-0 flex-col">
          <MessageScroller.Provider key={active} defaultScrollPosition="end">
            <MessageScroller.Root className="relative min-h-0 flex-1 overflow-hidden">
              <MessageScroller.Viewport
                ref={transcript}
                aria-label="Chat transcript"
                className="h-full overflow-y-auto overscroll-contain"
                preserveScrollOnPrepend
                onScroll={({ currentTarget }) => {
                  followLatest.current = currentTarget.scrollHeight - currentTarget.clientHeight - currentTarget.scrollTop <= 48;
                }}
              >
                <MessageScroller.Content className="flex min-h-full flex-col gap-4 px-5 py-5 sm:px-7">
                  {loading && <p role="status" className="text-sm text-muted-foreground">Loading conversation…</p>}
                  {active && historyCursor && (
                    <Button variant="outline" disabled={busy || loading} onClick={() => void run(async () => {
                      const page = await getChatMessages(await token(), active, historyCursor);

                      setMessages((current) => [...page.messages, ...current]);

                      setHistoryCursor(page.nextCursor);
                    })}>Earlier messages</Button>
                  )}
                  {messages.map((message) => (
                    <MessageScroller.Item key={message.id} messageId={message.id}>
                      <ChatMessage align={message.role === 'user' ? 'end' : 'start'}>
                        <Bubble variant={message.role === 'user' ? 'tinted' : 'outline'}>
                          <p className="mb-1 text-xs font-semibold text-muted-foreground">{message.role === 'user' ? 'You' : 'ViralLens'}</p>
                          <p className="whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed">{message.content}</p>
                          {!!message.citations.length && (
                            <div className="mt-3 flex flex-wrap gap-2">
                              {sourcesByFile(message.citations).map((group) => (
                                <Button key={group[0].versionId} className="h-auto max-w-full gap-2 whitespace-normal py-1.5 text-left text-xs" variant="outline" onClick={() => setSource(group)}>
                                  <FileText aria-hidden="true" className="size-4 shrink-0" />
                                  <span className="min-w-0 wrap-anywhere">{group[0].name}</span>
                                </Button>
                              ))}
                            </div>
                          )}
                        </Bubble>
                      </ChatMessage>
                    </MessageScroller.Item>
                  ))}
                  {pendingQuestion && (
                    <>
                      <MessageScroller.Item messageId="pending-question">
                        <ChatMessage align="end">
                          <Bubble variant="tinted">
                            <p className="whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed">{pendingQuestion}</p>
                          </Bubble>
                        </ChatMessage>
                      </MessageScroller.Item>
                      <MessageScroller.Item messageId="pending-answer">
                        <ChatMessage>
                          <Bubble>
                            <p className="text-xs font-semibold text-muted-foreground">ViralLens</p>
                            {streamedText
                              ? <p aria-live="off" className="whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed">{streamedText}</p>
                              : <p role="status" className="text-sm text-muted-foreground">Looking for evidence…</p>}
                          </Bubble>
                        </ChatMessage>
                      </MessageScroller.Item>
                    </>
                  )}
                  {!loading && !messages.length && !pendingQuestion && (
                    <div className="mx-auto flex min-h-52 flex-1 flex-col items-center justify-center px-1 py-8 text-center sm:py-12">
                      <span className="chat-emblem" aria-hidden="true">✦</span>
                      <h3 className="mt-4 text-2xl font-semibold tracking-title sm:text-[1.7rem]">{active ? 'What would you like to find?' : 'Find answers in your files.'}</h3>
                      <p className="mt-2 max-w-[33ch] text-sm leading-relaxed text-muted-foreground">
                        {active ? 'Ask a question about your ready documents.' : 'Start a chat to ask a question and see the evidence behind the answer.'}
                      </p>
                    </div>
                  )}
                </MessageScroller.Content>
              </MessageScroller.Viewport>
              <MessageScroller.Button
                aria-label="Latest messages"
                title="Latest messages"
                className="absolute bottom-3 left-1/2 -translate-x-1/2 data-[active=false]:hidden"
                direction="end"
                render={<Button variant="outline" className="size-10 p-0" />}
              >
                <ArrowDown aria-hidden="true" className="size-4" />
              </MessageScroller.Button>
              {source && selectedFile && (
                <aside aria-label="Citation evidence" className="absolute inset-x-3 bottom-3 z-10 max-h-[85%] overflow-y-auto rounded-2xl border border-border bg-card p-4 shadow-lg">
                  <div className="flex items-start justify-between gap-2">
                    <p className="wrap-anywhere text-sm font-semibold">{selectedFile.name}</p>
                    <Button type="button" className="size-10 shrink-0 p-0" variant="outline" aria-label="Close sources" title="Close sources" onClick={() => setSource(undefined)}>
                      <X aria-hidden="true" className="size-4" />
                    </Button>
                  </div>
                  <ul className="my-4 space-y-4">
                    {source.map((citation) => (
                      <li key={citation.number}>
                        <p className="text-xs font-semibold text-muted-foreground">[{citation.number}] {locator(citation)}</p>
                        <blockquote className="mt-1 whitespace-pre-wrap wrap-anywhere text-sm">{citation.quote}</blockquote>
                      </li>
                    ))}
                  </ul>
                  <Button className="h-8 text-xs" variant="outline" disabled={downloading} onClick={async () => {
                    setDownloading(true);

                    setFailure('');

                    try {
                      await downloadSource(await token(), selectedFile.documentId, selectedFile.versionId);
                    } catch (error) {
                      setFailure(error instanceof Error ? error.message : 'The original is unavailable.');
                    } finally {
                      setDownloading(false);
                    }
                  }}><Download aria-hidden="true" className="mr-2 size-4" /> Download original</Button>
                </aside>
              )}
            </MessageScroller.Root>
          </MessageScroller.Provider>
          <div className="shrink-0 border-t border-border px-5 py-4 sm:px-7">
            {active ? (
              <form onSubmit={submit} className="flex items-end gap-2 rounded-2xl border border-border bg-input p-2 focus-within:border-ring">
                <label htmlFor="chat-question" className="sr-only">Ask a question</label>
                <textarea id="chat-question" value={question} maxLength={400} rows={2}
                  onChange={(event) => setQuestion(event.target.value)} disabled={busy || loading}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;

                    event.preventDefault();

                    if (!event.repeat && !busy && !loading && question.trim()) event.currentTarget.form?.requestSubmit();
                  }}
                  placeholder="Ask a question about your documents…"
                  className="min-w-0 flex-1 resize-none rounded-xl bg-transparent px-2.5 py-2 text-base leading-relaxed focus-visible:outline-primary sm:text-sm" />
                <Button type="submit" className="size-10 shrink-0 p-0" aria-label="Send question" title="Send question" disabled={busy || loading || !question.trim()}>
                  <ArrowUp aria-hidden="true" className="size-5" />
                </Button>
              </form>
            ) : null}
            {busy && !pendingQuestion && <p role="status" className="mt-2 text-sm text-muted-foreground">Working…</p>}
            {failure && <p role="alert" className="mt-2 text-sm text-destructive">{failure}</p>}
          </div>
        </div>
      </div>
    </section>
  );
}
