import React, { useMemo, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import hljs from 'highlight.js/lib/common';
import { Check, Copy, ExternalLink, WrapText } from 'lucide-react';
import { motion } from 'framer-motion';

interface MarkdownRendererProps {
  content: string;
  streaming?: boolean;
  compact?: boolean;
}

const LANG_DISPLAY_NAMES: Record<string, string> = {
  ts: 'TypeScript',
  tsx: 'TSX',
  js: 'JavaScript',
  jsx: 'JSX',
  py: 'Python',
  python: 'Python',
  rs: 'Rust',
  rust: 'Rust',
  go: 'Go',
  sh: 'Shell',
  bash: 'Bash',
  zsh: 'Shell',
  powershell: 'PowerShell',
  ps1: 'PowerShell',
  cmd: 'CMD',
  json: 'JSON',
  yaml: 'YAML',
  yml: 'YAML',
  toml: 'TOML',
  md: 'Markdown',
  markdown: 'Markdown',
  html: 'HTML',
  css: 'CSS',
  scss: 'SCSS',
  sql: 'SQL',
  cpp: 'C++',
  c: 'C',
  cs: 'C#',
  java: 'Java',
  kt: 'Kotlin',
  swift: 'Swift',
  diff: 'Diff',
  xml: 'XML',
  dockerfile: 'Dockerfile',
  plaintext: 'Text',
  text: 'Text',
};

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function highlightCode(code: string, lang?: string): { html: string; detectedLang: string } {
  const normalized = (lang ?? '').trim().toLowerCase();
  try {
    if (normalized && hljs.getLanguage(normalized)) {
      const result = hljs.highlight(code, { language: normalized, ignoreIllegals: true });
      return { html: result.value, detectedLang: normalized };
    }
    if (normalized === 'tsx') {
      const result = hljs.highlight(code, { language: 'typescript', ignoreIllegals: true });
      return { html: result.value, detectedLang: 'tsx' };
    }
    if (normalized === 'jsx') {
      const result = hljs.highlight(code, { language: 'javascript', ignoreIllegals: true });
      return { html: result.value, detectedLang: 'jsx' };
    }
    if (normalized === 'text' || normalized === 'plaintext' || normalized === 'txt') {
      return { html: escapeHtml(code), detectedLang: 'text' };
    }
    if (!normalized && code.length <= 12_000) {
      const auto = hljs.highlightAuto(code);
      if (auto.relevance >= 4 && auto.language) {
        return { html: auto.value, detectedLang: auto.language };
      }
    }
  } catch {
    // Fallback to plain escaped text if highlighting fails on partial streaming input
  }
  return { html: escapeHtml(code), detectedLang: normalized || 'text' };
}

const CodeBlock: React.FC<{ code: string; language?: string }> = ({ code, language }) => {
  const [copied, setCopied] = useState(false);
  const [wrapLines, setWrapLines] = useState(false);

  const trimmedCode = code.replace(/\n$/, '');
  const lineCount = useMemo(
    () => (trimmedCode ? trimmedCode.split('\n').length : 0),
    [trimmedCode]
  );

  const { html, detectedLang } = useMemo(
    () => highlightCode(trimmedCode, language),
    [trimmedCode, language]
  );

  const displayLang =
    LANG_DISPLAY_NAMES[language?.toLowerCase() ?? ''] ||
    LANG_DISPLAY_NAMES[detectedLang] ||
    (language || detectedLang || 'Code').toUpperCase();

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(trimmedCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard write unavailable
    }
  };

  return (
    <div className="my-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code)] overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-[var(--bg-code-header)] border-b border-[var(--border-subtle)]">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[11px] font-medium text-[var(--text-secondary)]">
            {displayLang}
          </span>
          {lineCount > 1 && (
            <span className="text-[10.5px] font-mono-code text-[var(--text-muted)]">
              {lineCount} lines
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setWrapLines((v) => !v)}
            title={wrapLines ? 'Disable line wrap' : 'Wrap long lines'}
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] transition-colors ${
              wrapLines
                ? 'bg-[var(--bg-surface-active)] text-[var(--text-primary)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
            }`}
          >
            <WrapText className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors"
          >
            {copied ? (
              <>
                <Check className="w-3 h-3 text-[var(--status-success-text)]" />
                <span className="text-[var(--status-success-text)]">Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>
      </div>

      <div className="overflow-x-auto max-h-[460px] overflow-y-auto">
        <pre
          className={`m-0 px-3.5 py-3 font-mono-code text-[12px] leading-[1.6] ${
            wrapLines ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
          }`}
        >
          <code
            className="hljs block font-mono-code"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        </pre>
      </div>
    </div>
  );
};

function openExternalLink(href: string | undefined, e: React.MouseEvent<HTMLAnchorElement>) {
  if (!href) return;
  if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
    e.preventDefault();
    if (window.openmi?.openExternal) {
      void window.openmi.openExternal(href);
    }
  }
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = React.memo(
  ({ content, streaming = false, compact = false }) => {
    const normalized = useMemo(() => content.replace(/\r\n/g, '\n'), [content]);

    const components: Components = useMemo(
      () => ({
        h1: ({ children }) => (
          <h1
            className={`${
              compact ? 'text-[14px]' : 'text-[17px]'
            } font-semibold tracking-tight text-[var(--text-primary)] mt-5 mb-2.5 pb-1.5 border-b border-[var(--border-subtle)]`}
          >
            {children}
          </h1>
        ),
        h2: ({ children }) => (
          <h2
            className={`${
              compact ? 'text-[13.5px]' : 'text-[15.5px]'
            } font-semibold tracking-tight text-[var(--text-primary)] mt-4 mb-2 pb-1 border-b border-[var(--border-subtle)]`}
          >
            {children}
          </h2>
        ),
        h3: ({ children }) => (
          <h3
            className={`${
              compact ? 'text-[13px]' : 'text-[14px]'
            } font-semibold text-[var(--text-primary)] mt-3.5 mb-1.5`}
          >
            {children}
          </h3>
        ),
        h4: ({ children }) => (
          <h4 className="text-[13.5px] font-semibold text-[var(--text-primary)] mt-3 mb-1">
            {children}
          </h4>
        ),
        h5: ({ children }) => (
          <h5 className="text-[13px] font-medium text-[var(--text-secondary)] mt-2.5 mb-1">
            {children}
          </h5>
        ),
        h6: ({ children }) => (
          <h6 className="text-[12.5px] font-medium text-[var(--text-muted)] uppercase tracking-wider mt-2.5 mb-1">
            {children}
          </h6>
        ),
        p: ({ children }) => (
          <p className={`${compact ? 'my-1.5 leading-relaxed' : 'my-2.5 leading-[1.68]'} break-words`}>
            {children}
          </p>
        ),
        ul: ({ children }) => (
          <ul className="my-2 pl-5 list-disc space-y-1 marker:text-[var(--text-muted)]">
            {children}
          </ul>
        ),
        ol: ({ children }) => (
          <ol className="my-2 pl-5 list-decimal space-y-1 marker:text-[var(--text-muted)]">
            {children}
          </ol>
        ),
        li: ({ children }) => (
          <li className="leading-[1.65] pl-0.5 [&>p]:my-1 break-words">{children}</li>
        ),
        blockquote: ({ children }) => (
          <blockquote className="my-3 pl-3.5 pr-3 py-2 border-l-2 border-[var(--border-strong)] bg-[var(--bg-surface)] rounded-r-lg text-[var(--text-secondary)] [&>p]:my-1">
            {children}
          </blockquote>
        ),
        hr: () => <hr className="my-4 border-0 border-t border-[var(--border-subtle)]" />,
        strong: ({ children }) => (
          <strong className="font-semibold text-[var(--text-primary)]">{children}</strong>
        ),
        em: ({ children }) => <em className="italic text-[var(--text-secondary)]">{children}</em>,
        del: ({ children }) => (
          <del className="line-through text-[var(--text-muted)]">{children}</del>
        ),
        a: ({ href, children }) => (
          <a
            href={href}
            onClick={(e) => openExternalLink(href, e)}
            title={href}
            className="inline-flex items-center gap-0.5 text-[var(--text-primary)] underline decoration-[var(--border-strong)] hover:decoration-[var(--text-primary)] underline-offset-2 transition-colors break-all"
          >
            <span>{children}</span>
            {href && /^https?:\/\//i.test(href) && (
              <ExternalLink className="w-3 h-3 inline shrink-0 opacity-65" />
            )}
          </a>
        ),
        table: ({ children }) => (
          <div className="my-3 overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)]">
            <table className="w-full border-collapse text-left text-[12.5px]">{children}</table>
          </div>
        ),
        thead: ({ children }) => (
          <thead className="bg-[var(--bg-surface)] border-b border-[var(--border-subtle)] text-[var(--text-primary)]">
            {children}
          </thead>
        ),
        tbody: ({ children }) => (
          <tbody className="divide-y divide-[var(--border-subtle)] text-[var(--text-secondary)]">
            {children}
          </tbody>
        ),
        tr: ({ children }) => (
          <tr className="hover:bg-[var(--bg-surface)] transition-colors">{children}</tr>
        ),
        th: ({ children }) => (
          <th className="px-3 py-2 font-semibold text-[var(--text-primary)] whitespace-nowrap">
            {children}
          </th>
        ),
        td: ({ children }) => <td className="px-3 py-2 align-top break-words">{children}</td>,
        input: ({ checked, type }) => {
          if (type === 'checkbox') {
            return (
              <input
                type="checkbox"
                checked={Boolean(checked)}
                readOnly
                className="mr-1.5 align-middle rounded cursor-default"
              />
            );
          }
          return null;
        },
        pre: ({ children }) => <>{children}</>,
        code: ({ className, children, node }) => {
          const rawText = String(children ?? '');
          const match = /language-([^\s]+)/.exec(className || '');
          const isBlock =
            Boolean(match) ||
            rawText.includes('\n') ||
            (node?.position &&
              node.position.start.line !== node.position.end.line);

          if (isBlock) {
            return <CodeBlock code={rawText} language={match?.[1]} />;
          }

          return (
            <code className="font-mono-code text-[12px] px-1.5 py-[1px] rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] break-words">
              {children}
            </code>
          );
        },
      }),
      [compact]
    );

    return (
      <div
        className={`openmi-markdown select-text ${
          compact
            ? 'text-xs text-[var(--text-secondary)]'
            : 'text-[14px] text-[var(--text-primary)]'
        }`}
      >
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
          {normalized}
        </ReactMarkdown>
        {streaming && (
          <motion.span
            aria-label="Streaming response"
            animate={{ opacity: [1, 0.2, 1] }}
            transition={{ duration: 0.85, repeat: Infinity, ease: 'easeInOut' }}
            className="inline-block w-1.5 h-4 ml-1 align-middle bg-[var(--text-primary)] rounded-sm"
          />
        )}
      </div>
    );
  }
);

MarkdownRenderer.displayName = 'MarkdownRenderer';
