import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";

export interface SafeMarkdownProps {
  content: string;
  className?: string;
}

const MARKDOWN_COMPONENTS: Components = {
  p: ({ children }) => <p className="m-0 whitespace-pre-wrap">{children}</p>,
  ul: ({ children }) => <ul className="flex list-disc flex-col gap-1 ps-5">{children}</ul>,
  ol: ({ children }) => <ol className="flex list-decimal flex-col gap-1 ps-5">{children}</ol>,
  li: ({ children }) => <li className="space-y-1">{children}</li>,
  strong: ({ children }) => <strong className="font-semibold text-accent-foreground">{children}</strong>,
  code: ({ children }) => (
    <code className="rounded bg-muted px-2 py-1 font-mono text-xs text-accent-foreground">
      {children}
    </code>
  ),
  pre: ({ children }) => (
    <pre className="overflow-x-auto rounded-lg bg-muted p-3 font-mono text-sm text-foreground [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-inherit">
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full border-collapse text-sm [&_tbody_tr:last-child_td]:border-b-0">
        {children}
      </table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border-b border-border bg-muted/60 px-3 py-2 text-left font-semibold">
      {children}
    </th>
  ),
  td: ({ children }) => <td className="border-b border-border px-3 py-2">{children}</td>,
};

// Disable raw HTML, remote images, and links so untrusted DB rows cannot inject scripts or exfiltrate via beacons.
export function SafeMarkdown({ content, className }: SafeMarkdownProps) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-4 text-base wrap-anywhere text-foreground", className)}>
      <Markdown
        skipHtml
        disallowedElements={["img", "a"]}
        unwrapDisallowed
        urlTransform={() => ""}
        remarkPlugins={[remarkGfm]}
        components={MARKDOWN_COMPONENTS}
      >
        {content}
      </Markdown>
    </div>
  );
}
