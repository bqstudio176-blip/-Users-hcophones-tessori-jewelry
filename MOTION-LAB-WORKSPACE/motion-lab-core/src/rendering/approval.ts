import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { productionHash, readJson, type Project } from '../utilities/project.js';

const ApprovalSchema = z.object({ by: z.string().min(1), date: z.string(), hash: z.string(), note: z.string(), acceptedPending: z.array(z.string()) });
export type Approval = z.infer<typeof ApprovalSchema>;
const file = (p: Project) => path.join(p.dir, 'APPROVAL.json');

/** Records the client's own decision. The hash ties it to exactly what they saw. */
export const approve = (p: Project, by: string, note: string, acceptedPending: string[]) => {
  const a: Approval = { by, date: new Date().toISOString(), hash: productionHash(p), note, acceptedPending };
  writeFileSync(file(p), JSON.stringify(a, null, 2));
  return a;
};

export const requireApproval = (p: Project): Approval => {
  if (!existsSync(file(p))) throw new Error(`"${p.spec.id}" has no client approval. Review the master in OUTPUT/previews, then: motion-lab approve ${p.spec.id} --by "<name>"`);
  const a = ApprovalSchema.parse(readJson(file(p)));
  if (a.hash !== productionHash(p)) throw new Error(`"${p.spec.id}" changed after ${a.by} approved it on ${a.date}. It needs a new review`);
  return a;
};
