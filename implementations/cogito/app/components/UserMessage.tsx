"use client";

import { CopilotChatUserMessage } from "@copilotkit/react-core/v2";
import type { ComponentProps } from "react";
import { fileBadge, splitAttachments, type Chip } from "./attachments";

type Props = ComponentProps<typeof CopilotChatUserMessage>;

/** An image: a thumbnail that opens the full image in a new tab (the server serves checked images inline). */
function ImageChip({ chip }: { chip: Chip & { id: string } }) {
  const src = `/api/files/${chip.id}`;
  return (
    <a className="file-chip image-chip" href={src} target="_blank" rel="noopener" title={`Open ${chip.name}`}>
      <img className="image-chip-thumb" src={src} alt={chip.name} loading="lazy" decoding="async" />
      <span className="file-chip-text">
        <span className="file-chip-name">{chip.name}</span>
        {chip.summary ? <span className="file-chip-sub">{chip.summary}</span> : null}
      </span>
    </a>
  );
}

function FileChip({ chip }: { chip: Chip }) {
  if (chip.image && chip.id && !chip.unavailable) return <ImageChip chip={{ ...chip, id: chip.id }} />;
  const body = (
    <>
      <span className="file-chip-badge" data-kind={fileBadge(chip.name).toLowerCase()}>{fileBadge(chip.name)}</span>
      <span className="file-chip-text">
        <span className="file-chip-name">{chip.name}</span>
        {chip.summary ? <span className="file-chip-sub">{chip.summary}</span> : null}
      </span>
    </>
  );
  return chip.id && !chip.unavailable
    ? <a className="file-chip" href={`/api/files/${chip.id}`} download={chip.name} title={`Download ${chip.name}`}>{body}</a>
    : <span className="file-chip" data-unavailable={chip.unavailable || undefined}>{body}</span>;
}

/** User message with attachment chips above the bubble (live parts or reloaded note lines). */
function UserWithFiles(props: Props) {
  const { text, chips } = splitAttachments(props.message.content);
  if (!chips.length) return <CopilotChatUserMessage {...props} />;
  const message = { ...props.message, content: text } as Props["message"];
  return (
    <CopilotChatUserMessage {...props} message={message}>
      {({ messageRenderer, toolbar }) => (
        <div data-testid="copilot-user-message" className="copilotKitMessage copilotKitUserMessage user-with-files" data-message-id={props.message.id}>
          <div className="file-chips">{chips.map((c, i) => <FileChip key={c.id ?? `${c.name}-${i}`} chip={c} />)}</div>
          {text ? messageRenderer : null}
          {toolbar}
        </div>
      )}
    </CopilotChatUserMessage>
  );
}

// The chat's slot type expects the component's static sub-components too, so carry them over.
export const UserMessageWithFiles = Object.assign(UserWithFiles, CopilotChatUserMessage);
