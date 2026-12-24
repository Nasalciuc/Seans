import type { Database } from '@seans/common/db';
import { type GrpcHandlers, type Metadata, parse, requireIdentity } from '@seans/common/grpc';
import { GrpcController } from '@seans/common/grpc-server';
import { InjectDb } from '@seans/common/infra';
import {
  type GetMeRequest,
  type GetProfilesRequest,
  type UpdateMeRequest,
  UsersServiceService,
} from '@seans/contracts/users';
import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { profiles } from './schema.js';

const updateMeSchema = z.object({
  displayName: z
    .string()
    .normalize('NFC')
    .trim()
    // Letters of any alphabet, but nothing invisible: a name must not imitate another one.
    .regex(/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._'’-]{1,39}$/u)
    .regex(/^\P{Default_Ignorable_Code_Point}+$/u)
    .optional(),
  locale: z.enum(['ro', 'ru']).optional(),
});

const getProfilesSchema = z.array(z.uuid()).max(100);

/** A neutral name until the person picks one. The email never leaves auth, not even as a hint. */
const defaultName = (accountId: string) =>
  `Spectator ${(Number.parseInt(accountId.slice(-6), 16) % 9000) + 1000}`;

@GrpcController('UsersService', UsersServiceService)
export class UsersController implements GrpcHandlers<typeof UsersServiceService> {
  constructor(@InjectDb() private readonly db: Database) {}

  async getMe(_request: GetMeRequest, metadata: Metadata) {
    const { accountId } = requireIdentity(metadata);
    const [known] = await this.db.select().from(profiles).where(eq(profiles.accountId, accountId));
    return { profile: known ?? (await this.save(accountId, {})) };
  }

  async updateMe(request: UpdateMeRequest, metadata: Metadata) {
    const { accountId } = requireIdentity(metadata);
    return { profile: await this.save(accountId, parse(updateMeSchema, request)) };
  }

  async getProfiles(request: GetProfilesRequest) {
    const ids = parse(getProfilesSchema, request.accountIds);
    if (ids.length === 0) return { profiles: [] };
    return {
      profiles: await this.db.select().from(profiles).where(inArray(profiles.accountId, ids)),
    };
  }

  /** The profile appears the first time someone asks for it, so a login never waits for us. */
  private async save(accountId: string, changes: z.output<typeof updateMeSchema>) {
    const [profile] = await this.db
      .insert(profiles)
      .values({ accountId, displayName: defaultName(accountId), ...defined(changes) })
      .onConflictDoUpdate({
        target: profiles.accountId,
        // Writing the key over itself returns the row even when nothing changes.
        set: { accountId, ...defined(changes) },
      })
      .returning();
    if (!profile) throw new Error('upsert returned no profile');
    return profile;
  }
}

const defined = <T extends object>(value: T) =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]?: NonNullable<T[K]>;
  };
