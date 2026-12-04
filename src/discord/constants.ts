/**
 * Discord API numbers the bot uses at runtime. discord-api-types is used for types only
 * (its enums are CommonJS, which the Workers test runtime cannot load), so the values we
 * need live here, typed as the matching discord-api-types enum members.
 */
import type {
  ApplicationCommandOptionType as AO,
  ApplicationCommandType as AT,
  ButtonStyle as BS,
  ChannelType as CT,
  ComponentType as CO,
  InteractionContextType as ICT,
  InteractionResponseType as IR,
  InteractionType as IT,
  MessageFlags as MF,
  TextInputStyle as TS,
} from "discord-api-types/v10";

export const InteractionType = {
  Ping: 1 as IT.Ping,
  ApplicationCommand: 2 as IT.ApplicationCommand,
  MessageComponent: 3 as IT.MessageComponent,
  ApplicationCommandAutocomplete: 4 as IT.ApplicationCommandAutocomplete,
  ModalSubmit: 5 as IT.ModalSubmit,
} as const;

export const InteractionResponseType = {
  Pong: 1 as IR.Pong,
  ChannelMessageWithSource: 4 as IR.ChannelMessageWithSource,
  DeferredChannelMessageWithSource: 5 as IR.DeferredChannelMessageWithSource,
  DeferredMessageUpdate: 6 as IR.DeferredMessageUpdate,
  UpdateMessage: 7 as IR.UpdateMessage,
  ApplicationCommandAutocompleteResult: 8 as IR.ApplicationCommandAutocompleteResult,
  Modal: 9 as IR.Modal,
} as const;

export const ApplicationCommandType = {
  ChatInput: 1 as AT.ChatInput,
} as const;

export const ApplicationCommandOptionType = {
  Subcommand: 1 as AO.Subcommand,
  SubcommandGroup: 2 as AO.SubcommandGroup,
  String: 3 as AO.String,
  Integer: 4 as AO.Integer,
  Boolean: 5 as AO.Boolean,
  User: 6 as AO.User,
  Number: 10 as AO.Number,
  Attachment: 11 as AO.Attachment,
} as const;

export const ComponentType = {
  ActionRow: 1 as CO.ActionRow,
  Button: 2 as CO.Button,
  StringSelect: 3 as CO.StringSelect,
  TextInput: 4 as CO.TextInput,
  Label: 18 as CO.Label,
} as const;

export const ButtonStyle = {
  Primary: 1 as BS.Primary,
  Secondary: 2 as BS.Secondary,
  Success: 3 as BS.Success,
  Danger: 4 as BS.Danger,
} as const;

export const TextInputStyle = {
  Short: 1 as TS.Short,
  Paragraph: 2 as TS.Paragraph,
} as const;

export const MessageFlags = {
  Ephemeral: 64 as MF.Ephemeral,
} as const;

export const ChannelType = {
  GuildText: 0 as CT.GuildText,
} as const;

export const InteractionContextType = {
  Guild: 0 as ICT.Guild,
} as const;
