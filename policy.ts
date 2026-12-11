import { z } from "zod";

export const profileId = z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N} _-]{0,47}$/u);
export const projectId = z.string().regex(/^[a-zA-Z0-9_-]{1,125}$/);
const poolId = z.string().uuid();
const destination = z.union([z.literal("off"), poolId]);
const name = z.string().trim().min(1).max(64);

export const poolSchema = z.object({
  id: poolId, name,
  strategy: z.enum(["order", "limit"]),
  priorities: z.record(profileId,z.number().int().min(1).max(9999)).optional(),
  accounts: z.array(profileId).max(64).refine(ids => new Set(ids).size === ids.length),
});
export const configSchema = z.object({
  pools: z.array(poolSchema).max(64).refine(pools => new Set(pools.map(p => p.id)).size === pools.length),
  defaultPool: destination,
  assignments: z.record(projectId, destination),
}).superRefine((config, ctx) => {
  const ids = new Set(config.pools.map(pool => pool.id));
  const names = new Set(config.pools.map(pool => pool.name.toLowerCase()));
  if (names.size !== config.pools.length || [config.defaultPool, ...Object.values(config.assignments)].some(id => id !== "off" && !ids.has(id))) {
    ctx.addIssue({code:"custom",message:"Check pool names and project assignments."});
  }
});
export type Config = z.infer<typeof configSchema>;
export type Pool = z.infer<typeof poolSchema>;
export const empty: Config = {pools:[], defaultPool:"off", assignments:{}};


export function orderedAccounts(pool: Pool): string[] {
  return pool.accounts.map((id,index)=>({id,index,priority:pool.priorities?.[id] ?? index+1}))
    .sort((a,b)=>a.priority-b.priority || a.index-b.index).map(account=>account.id);
}
