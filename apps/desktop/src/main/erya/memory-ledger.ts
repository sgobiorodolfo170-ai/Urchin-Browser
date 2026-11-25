import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
  type Stats,
} from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
const headerSchema = z
  .object({
    version: z.literal(1),
    profileId: z.string().uuid(),
    workspaceId: z.string().min(1).max(80),
    generation: z.string().uuid(),
  })
  .strict();
const recordSchema = z
  .object({
    revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    retired: z.array(z.string().uuid()).max(50),
    previous: z.string().length(64),
    hash: z.string().length(64),
  })
  .strict();
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export interface EryaMemoryLedger {
  read(workspaceId: string): { generation: string; revision: number; retired: Set<string> } | null;
  append(workspaceId: string, revision: number, retired: string[], fresh: boolean): void;
  reset(workspaceId: string, revision: number, retired: string[]): void;
}
/** 独立追加台账，不进入记忆快照。部分写入/损坏必须隔离，不截断后继续。 */
export class FileEryaMemoryLedger implements EryaMemoryLedger {
  private readonly cache = new Map<
    string,
    {
      generation: string;
      revision: number;
      retired: Set<string>;
      hash: string;
      stat: Stats;
      profileId: string;
      fingerprint: string;
    }
  >();
  constructor(
    private readonly directory: string,
    private readonly profileId: () => string,
  ) {}
  private path(workspaceId: string) {
    return join(this.directory, createHash('sha256').update(workspaceId).digest('hex') + '.jsonl');
  }
  private load(workspaceId: string) {
    if (existsSync(this.directory) && lstatSync(this.directory).isSymbolicLink())
      throw Error('STATE');
    const path = this.path(workspaceId);
    if (!existsSync(path)) return null;
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 8 * 1024 * 1024)
      throw Error('STATE');
    const fingerprint = [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
    const cached = this.cache.get(workspaceId);
    if (cached?.fingerprint === fingerprint && cached.profileId === this.profileId()) return cached;
    const text = readFileSync(path, 'utf8');
    if (!text.endsWith('\n')) throw Error('STATE');
    const lines = text.trimEnd().split('\n');
    const header = headerSchema.parse(JSON.parse(lines.shift()!));
    if (header.profileId !== this.profileId() || header.workspaceId !== workspaceId)
      throw Error('STATE');
    let hash = digest(header),
      revision = 0;
    const retired = new Set<string>();
    for (const line of lines) {
      const record = recordSchema.parse(JSON.parse(line));
      const { hash: expected, ...body } = record;
      if (record.revision <= revision || record.previous !== hash || digest(body) !== expected)
        throw Error('STATE');
      revision = record.revision;
      hash = expected;
      record.retired.forEach((id) => retired.add(id));
    }
    const result = {
      generation: header.generation,
      revision,
      retired,
      hash,
      stat,
      profileId: header.profileId,
      fingerprint,
    };
    this.cache.set(workspaceId, result);
    return result;
  }
  read(workspaceId: string) {
    return this.load(workspaceId);
  }
  append(workspaceId: string, revision: number, retired: string[], fresh: boolean) {
    const prior = this.load(workspaceId);
    if ((!prior && !fresh) || (prior && revision <= prior.revision)) throw Error('STATE');
    mkdirSync(this.directory, { recursive: true });
    if (lstatSync(this.directory).isSymbolicLink()) throw Error('STATE');
    const header = headerSchema.parse({
      version: 1,
      profileId: this.profileId(),
      workspaceId,
      generation: randomUUID(),
    });
    const body = { revision, retired, previous: prior?.hash ?? digest(header) };
    const record = recordSchema.parse({ ...body, hash: digest(body) });
    const fd = openSync(this.path(workspaceId), prior ? 'a' : 'wx');
    try {
      const stat = fstatSync(fd);
      if (
        prior &&
        (stat.ino !== prior.stat.ino || stat.size !== prior.stat.size || stat.nlink !== 1)
      )
        throw Error('STATE');
      const bytes = Buffer.from(
        (prior ? '' : JSON.stringify(header) + '\n') + JSON.stringify(record) + '\n',
      );
      let offset = 0;
      while (offset < bytes.length) {
        const written = writeSync(fd, bytes, offset, bytes.length - offset);
        if (!written) throw Error('STATE');
        offset += written;
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
  reset(workspaceId: string, revision: number, retired: string[]) {
    if (existsSync(this.directory) && lstatSync(this.directory).isSymbolicLink())
      throw Error('STATE');
    this.cache.delete(workspaceId);
    const path = this.path(workspaceId);
    if (existsSync(path)) renameSync(path, path + '.quarantined-' + randomUUID());
    this.append(workspaceId, revision, retired, true);
  }
}
