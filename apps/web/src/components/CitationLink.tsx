import type { ReactNode } from "react";
import { Link, useInRouterContext } from "react-router";

export interface CitationLinkProps {
  chunkId: string;
  className?: string;
  children: ReactNode;
}

export function ragDocumentHref(chunkId: string): string {
  return `/documents/${encodeURIComponent(chunkId)}`;
}

export function CitationLink({ chunkId, className, children }: CitationLinkProps) {
  const inRouter = useInRouterContext();
  const href = ragDocumentHref(chunkId);

  if (inRouter) {
    return (
      <Link to={href} className={className}>
        {children}
      </Link>
    );
  }

  return (
    <a href={href} className={className}>
      {children}
    </a>
  );
}
