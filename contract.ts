import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {quotaWindow} from "./quota";
import {configSchema,profileId,projectId} from "./policy";
export * from "./policy";
const login = z.object({
  id:z.string().uuid(), profile:profileId, status:z.enum(["starting","waiting","ready","failed","cancelled"]),
  url:z.string().nullable(), code:z.string().nullable(), message:z.string().nullable(),
});
const view = z.object({
  config: configSchema,
  revision: z.number().int().nonnegative(),
  active: z.boolean(),
  language: z.enum(["en","ru"]),
  projects: z.array(z.object({id: projectId,name:z.string(),folder:z.string().nullable()})),
  accounts: z.array(z.object({id:profileId,label:z.string(),email:z.string().nullable(),plan:z.string().nullable().optional(),provider:z.enum(["Codex","Claude","Gemini"]),connection:z.enum(["Codex","OpenAI API","Claude","Gemini"]),status:z.string(),connected:z.boolean(),paused:z.boolean(),quota:z.array(quotaWindow),quotaCheckedAt:z.number().nullable(),quotaStatus:z.enum(["not-checked","available","unavailable","auth"]),remaining:z.number().min(0).max(100).nullable()})),

});
export type SettingsView = z.infer<typeof view>;
export const contract = defineRpcContract({
  modelRouterAccess: {input:z.object({threadId:z.string().regex(/^thr_[a-zA-Z0-9_-]{1,120}$/).nullable(),projectId:projectId.nullable()}),output:z.object({url:z.string().url(),token:z.string()})},
  answerRoute: {
    input:z.object({
      threadId:z.string().regex(/^thr_[a-zA-Z0-9_-]{1,120}$/),
      turnId:z.string().min(1).max(200),
      messageSeq:z.number().int().positive(),
      createdAt:z.number().int().positive(),
    }),
    output:z.object({poolName:z.string(),accountName:z.string(),email:z.string().nullable(),language:z.enum(["en","ru"])}).nullable(),
  },
  lastChatPool: { input:z.string().regex(/^thr_[a-zA-Z0-9_-]{1,120}$/),output:z.object({poolName:z.string().nullable(),accountName:z.string().nullable(),language:z.enum(["en","ru"])}) },
  read: { input:z.null(), output:view },
  setLanguage: {input:z.enum(["en","ru"]),output:z.null()},
  setRouting: {input:z.boolean(),output:z.boolean()},
  renameAccount: {input:z.object({id:profileId,name:z.string().trim().min(1).max(64)}),output:view},
  refreshQuotas: {input:z.null(),output:view},
  renewCodex: {input:profileId,output:login},
  refreshQuota: {input:profileId,output:view},
  setAccountPaused: {input:z.object({id:profileId,paused:z.boolean()}),output:view},
  disconnectAccount: {input:z.object({id:profileId,revision:z.number().int().nonnegative()}),output:view},
  startLogin: {input:z.object({profile:profileId}),output:login},
  connectKey: {input:z.object({provider:z.enum(["OpenAI API","Claude","Gemini"]),profile:profileId,key:z.string().min(1).max(8192)}),output:z.null()},
  pollLogin: {input:z.string().uuid(),output:login},
  cancelLogin: {input:z.string().uuid(),output:login},
  save: { input:z.object({config:configSchema,revision:z.number().int().nonnegative()}), output:view },
});
