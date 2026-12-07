// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { Fragment, type ReactNode } from 'react';
import { parseMarkdown, type Inline, type MarkdownBlock } from './markdown.js';

/**
 * Markdown an agent wrote, drawn as React elements from what `parseMarkdown` read: every piece
 * of text is a text node, so nothing in it becomes markup. Headings start at `firstHeading`, so
 * that the agent's `#` sits below the headings of the screen it is shown in.
 */
export function Markdown({ text, className, firstHeading = 3 }: { text: string; className?: string; firstHeading?: number }) {
  return <div className={className ? `markdown ${className}` : 'markdown'}>{blocks(parseMarkdown(text), firstHeading)}</div>;
}

function blocks(list: MarkdownBlock[], firstHeading: number): ReactNode {
  return list.map((block, index) => <Fragment key={index}>{blockOf(block, firstHeading)}</Fragment>);
}

function blockOf(block: MarkdownBlock, firstHeading: number): ReactNode {
  switch (block.type) {
    case 'heading': {
      const Heading = `h${Math.min(6, block.level + firstHeading - 1)}` as 'h3';
      return <Heading>{inlines(block.children)}</Heading>;
    }
    case 'paragraph':
      return <p>{inlines(block.children)}</p>;
    case 'list': {
      const items = block.items.map((item, index) => <li key={index}>{blocks(item, firstHeading)}</li>);
      return block.ordered ? <ol start={block.start === 1 ? undefined : block.start}>{items}</ol> : <ul>{items}</ul>;
    }
    case 'code':
      return (
        <pre className="code mono" data-language={block.language || undefined}>
          {block.text}
        </pre>
      );
    case 'quote':
      return <blockquote>{blocks(block.blocks, firstHeading)}</blockquote>;
    case 'table':
      return (
        <div className="markdown-table">
          <table>
            <thead>
              <tr>
                {block.header.map((cell, column) => (
                  <th key={column} style={block.align[column] ? { textAlign: block.align[column] } : undefined}>
                    {inlines(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, index) => (
                <tr key={index}>
                  {row.map((cell, column) => (
                    <td key={column} style={block.align[column] ? { textAlign: block.align[column] } : undefined}>
                      {inlines(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'rule':
      return <hr />;
  }
}

function inlines(list: Inline[]): ReactNode {
  return list.map((piece, index) => <Fragment key={index}>{inlineOf(piece)}</Fragment>);
}

function inlineOf(piece: Inline): ReactNode {
  switch (piece.type) {
    case 'text':
      return piece.text;
    case 'code':
      return <code className="mono">{piece.text}</code>;
    case 'strong':
      return <strong>{inlines(piece.children)}</strong>;
    case 'em':
      return <em>{inlines(piece.children)}</em>;
    case 'strike':
      return <s>{inlines(piece.children)}</s>;
    case 'link':
      return (
        <a href={piece.href} target="_blank" rel="noreferrer noopener">
          {inlines(piece.children)}
        </a>
      );
    case 'break':
      return <br />;
  }
}
