import type { Message, SystemMessage, Tool } from "@earendil-works/pi-ai";
import {
  contentText,
  getCurrentSystemMessage,
  getCurrentTools,
} from "@earendil-works/pi-roam/v1/worker";
import { Option } from "effect";

export interface BridgeContext {
  readonly instructions: Option.Option<string>;
  readonly tools: ReadonlyArray<Tool>;
  readonly messages: ReadonlyArray<ConversationMessage>;
}

export type ConversationMessage = Exclude<Message, SystemMessage>;

export const renderSystemMessage = (
  message: SystemMessage
): Option.Option<string> => {
  const sections = Object.values(message.sections ?? {}).filter(
    (value): value is string => value !== null && value.length > 0
  );

  const parts = [contentText(message.content), ...sections].filter(
    (part) => part.length > 0
  );

  return parts.length > 0 ? Option.some(parts.join("\n\n")) : Option.none();
};

const isConversationMessage = (
  message: Message
): message is ConversationMessage => message.role !== "system";

export const conversationMessages = (
  messages: ReadonlyArray<Message>
): ReadonlyArray<ConversationMessage> => messages.filter(isConversationMessage);

export const toBridgeContext = (
  messages: ReadonlyArray<Message>
): BridgeContext => ({
  instructions: Option.flatMap(
    Option.fromNullishOr(getCurrentSystemMessage(messages)),
    renderSystemMessage
  ),
  tools: getCurrentTools(messages),
  messages: conversationMessages(messages),
});
