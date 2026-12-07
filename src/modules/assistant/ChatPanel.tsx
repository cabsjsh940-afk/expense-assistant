import React, { useEffect, useRef, useState } from 'react';
import { Bot, FolderUp, Loader2, Paperclip, SendHorizonal, X } from 'lucide-react';
import type { AssistantMessage, AssistantSession } from '../../shared/api/assistant-api';
import { QUICK_COMMANDS, formatClock } from './constants';
import { UPLOAD_ACCEPT, UPLOAD_MAX_FILES, filesFromInput } from './uploadFiles';

interface ChatPanelProps {
  session: AssistantSession | null;
  messages: AssistantMessage[];
  sending: boolean;
  uploading: boolean;
  onSend: (content: string) => Promise<void>;
  onUpload: (files: File[]) => Promise<void>;
  /** 窄屏下对话是浮层：由页面控制展开，桌面端恒显、不使用这两个属性 */
  mobileOpen?: boolean;
  onMobileClose?: () => void;
}

function MessageBubble({ message }: { message: AssistantMessage }) {
  const isUser = message.role === 'user';
  return (
    <div className={`flex gap-2.5 ${isUser ? 'flex-row-reverse' : 'flex-row'}`}>
      {!isUser && (
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
          <Bot size={15} />
        </span>
      )}
      <div className={`min-w-0 max-w-[86%] ${isUser ? 'items-end' : 'items-start'}`}>
        <div
          className={`whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2.5 text-[13px] leading-[1.65] ${
            isUser
              ? 'rounded-tr-sm bg-blue-600 text-white'
              : 'rounded-tl-sm bg-slate-50 text-slate-700 ring-1 ring-slate-200/70'
          }`}
        >
          {message.content}
        </div>
        <p className={`mt-1 text-[10px] text-slate-400 ${isUser ? 'text-right' : 'text-left'}`}>
          {formatClock(message.createdAt)}
        </p>
      </div>
    </div>
  );
}

export function ChatPanel({
  session, messages, sending, uploading, onSend, onUpload, mobileOpen = false, onMobileClose,
}: ChatPanelProps) {
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const folderRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const node = listRef.current;
    if (!node) { return; }
    node.scrollTop = node.scrollHeight;
  }, [messages.length, sending]);

  const submit = async () => {
    const text = draft.trim();
    if (!text || sending) { return; }
    setDraft('');
    await onSend(text);
  };

  return (
    <aside
      className={`${
        mobileOpen ? 'fixed inset-0 z-[60] flex' : 'hidden'
      } h-full w-full flex-col bg-white pt-[env(safe-area-inset-top)] lg:static lg:z-auto lg:flex lg:h-full lg:w-[420px] lg:shrink-0 lg:border-l lg:border-slate-200 lg:pt-0`}
    >
      <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold text-slate-900">报销助手</p>
          <p className="truncate text-[11px] text-slate-400">
            {session
              ? `${session.title || `报销整理 ${session.id}`}${session.archivedAt ? ' · 已归档，仍可编辑' : ''}`
              : '正在准备会话…'}
          </p>
        </div>
        <button
          type="button"
          onClick={onMobileClose}
          aria-label="关闭对话"
          className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600 lg:hidden"
        >
          <X size={18} />
        </button>
      </div>

      <div ref={listRef} className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {messages.map((message) => (
          <MessageBubble key={message.id} message={message} />
        ))}
        {sending && (
          <div className="flex items-center gap-2 text-[11px] text-slate-400">
            <Loader2 size={13} className="animate-spin" />
            正在处理…
          </div>
        )}
        {uploading && (
          <div className="flex items-center gap-2 text-[11px] text-slate-400">
            <Loader2 size={13} className="animate-spin" />
            正在识别发票…
          </div>
        )}
      </div>

      <div className="border-t border-slate-100 px-3 pb-[max(12px,env(safe-area-inset-bottom))] pt-2.5">
        <div className="mb-2 flex flex-wrap gap-1.5">
          {QUICK_COMMANDS.map((command) => (
            <button
              key={command.label}
              type="button"
              disabled={sending}
              onClick={() => { void onSend(command.text); }}
              className="rounded-full border border-slate-200 px-2.5 py-1 text-[11px] text-slate-500 transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-50"
            >
              {command.label}
            </button>
          ))}
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-2 shadow-sm focus-within:border-blue-400 focus-within:ring-2 focus-within:ring-blue-100">
          <textarea
            value={draft}
            rows={2}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void submit();
              }
            }}
            placeholder="例如：第 2 张改成住宿 / 滴滴那两张归到上海出差 / 总共多少钱"
            className="max-h-32 w-full resize-none border-0 bg-transparent px-1.5 py-1 text-[13px] text-slate-800 outline-none placeholder:text-slate-400"
          />
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                disabled={uploading}
                title="选择 PDF 或 Word 发票，可多选"
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] text-slate-500 transition hover:bg-slate-50 hover:text-slate-800 disabled:opacity-50"
              >
                {uploading ? <Loader2 size={13} className="animate-spin" /> : <Paperclip size={13} />}
                上传文件
              </button>
              <button
                type="button"
                onClick={() => folderRef.current?.click()}
                disabled={uploading}
                title="选择整个文件夹，自动挑出其中的 PDF 与 Word 发票"
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] text-slate-500 transition hover:bg-slate-50 hover:text-slate-800 disabled:opacity-50"
              >
                <FolderUp size={13} />
                上传文件夹
              </button>
            </div>
            <input
              ref={fileRef}
              type="file"
              accept={UPLOAD_ACCEPT}
              multiple
              className="hidden"
              onChange={(event) => {
                const files = filesFromInput(event.target);
                event.target.value = '';
                if (files.length > 0) { void onUpload(files); }
              }}
            />
            <input
              ref={folderRef}
              type="file"
              multiple
              className="hidden"
              onChange={(event) => {
                const files = filesFromInput(event.target);
                event.target.value = '';
                if (files.length > 0) { void onUpload(files); }
              }}
              // 非标准属性：React 没有类型，用展开对象塞进原生 input
              {...{ webkitdirectory: '', directory: '' }}
            />
            <button
              type="button"
              onClick={() => { void submit(); }}
              disabled={sending || draft.trim() === ''}
              className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1.5 text-[11px] font-medium text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <SendHorizonal size={13} />
              发送
            </button>
          </div>
        </div>
        <p className="mt-1.5 text-center text-[10px] text-slate-400">
          Enter 发送 · Shift+Enter 换行 · 支持 PDF / Word（.doc、.docx），可整文件夹上传
        </p>
      </div>
    </aside>
  );
}

export default ChatPanel;
