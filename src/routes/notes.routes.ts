import { FastifyInstance } from 'fastify';
import { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  CreateNoteBody,
  UpdateNoteBody,
  NoteParams,
  NoteQuerystring,
} from '../schemas/note.schemas.js';
import { prisma } from '../lib/prisma.js';

// ── Helpers ────────────────────────────────────────────────────────────

/**
 * Check whether a user is a member of a given team.
 */
async function isTeamMember(userId: string, teamId: string): Promise<boolean> {
  const membership = await prisma.teamMember.findUnique({
    where: { teamId_userId: { teamId, userId } },
  });
  return !!membership;
}

/**
 * Check whether a user is an ADMIN of a given team.
 */
async function isTeamAdmin(userId: string, teamId: string): Promise<boolean> {
  const membership = await prisma.teamMember.findUnique({
    where: { teamId_userId: { teamId, userId } },
  });
  return membership?.role === 'ADMIN';
}

/**
 * Check whether the caller may access a note.
 * - Personal notes (teamId=null): only the author may access.
 * - Team notes: only members of that team may access.
 */
async function canAccessNote(
  callerId: string,
  note: { authorId: string; teamId: string | null },
): Promise<boolean> {
  if (!note.teamId) {
    // Personal note — only the author
    return note.authorId === callerId;
  }
  // Team note — any team member
  return isTeamMember(callerId, note.teamId);
}

export async function noteRoutes(app: FastifyInstance) {
  const server = app.withTypeProvider<ZodTypeProvider>();

  // ── CREATE NOTE ─────────────────────────────────────────────────────
  server.post('/notes', {
    schema: {
      body: CreateNoteBody,
      description: 'Create a personal note or share one with a team',
      tags: ['Notes'],
    },
  }, async (request, reply) => {
    const { title, content, tags, authorId, teamId } = request.body;

    // The caller must be the author (you can only create notes as yourself)
    if (request.callerId !== authorId) {
      return reply.code(403).send({
        error: 'Forbidden',
        message: 'You can only create notes as yourself (authorId must be your own user ID).',
      });
    }

    // Verify the author exists
    const author = await prisma.user.findUnique({ where: { id: authorId } });
    if (!author) {
      return reply.code(404).send({
        error: 'Not Found',
        message: `User with id "${authorId}" not found.`,
      });
    }

    // If sharing to a team, verify the author is actually a member
    if (teamId) {
      const membership = await prisma.teamMember.findUnique({
        where: { teamId_userId: { teamId, userId: authorId } },
      });
      if (!membership) {
        return reply.code(403).send({
          error: 'Forbidden',
          message: 'Author must be a member of the team to create a shared note.',
        });
      }
    }

    const note = await prisma.note.create({
      data: { title, content, tags, authorId, teamId },
      include: {
        author: { select: { id: true, email: true, name: true } },
        team: { select: { id: true, name: true } },
      },
    });

    return reply.code(201).send(note);
  });

  // ── LIST & SEARCH NOTES (with Cursor Pagination & Tag Filtering) ────
  server.get('/notes', {
    schema: {
      querystring: NoteQuerystring,
      description:
        'List or search notes with cursor-based pagination. ' +
        'Supports keyword search across title and content (?q=), ' +
        'filtering by tag (?tag=), authorId, and/or teamId. ' +
        'Only returns notes the caller has access to.',
      tags: ['Notes'],
    },
  }, async (request) => {
    const { authorId, teamId, tag, q, cursor, limit } = request.query;
    const callerId = request.callerId;

    // Resolve the caller's team memberships for access scoping
    const callerMemberships = await prisma.teamMember.findMany({
      where: { userId: callerId },
      select: { teamId: true },
    });
    const callerTeamIds = callerMemberships.map((m) => m.teamId);

    // Build dynamic Prisma WHERE clause with access scoping:
    // Caller can see:  (1) their own personal notes  OR  (2) team notes for teams they belong to
    const accessFilter = {
      OR: [
        { authorId: callerId, teamId: null },  // own personal notes
        { teamId: { in: callerTeamIds } },     // team notes
      ],
    };

    const where: Record<string, any> = { AND: [accessFilter] };

    // Layer on user-specified filters
    const userFilters: Record<string, any> = {};
    if (authorId) userFilters.authorId = authorId;
    if (teamId) userFilters.teamId = teamId;

    // Tag filtering (PostgreSQL array containment)
    if (tag) {
      userFilters.tags = { has: tag };
    }

    // Keyword search across title and content (case-insensitive substring match)
    if (q) {
      userFilters.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { content: { contains: q, mode: 'insensitive' } },
      ];
    }

    if (Object.keys(userFilters).length > 0) {
      (where.AND as any[]).push(userFilters);
    }

    // Keyset / cursor-based pagination:
    // Request (limit + 1) items to determine if a subsequent page exists
    // without executing a costly COUNT(*) table scan.
    // Stable ordering: (createdAt DESC, id DESC) prevents page boundary skips
    const take = limit;
    const notes = await prisma.note.findMany({
      where,
      take: take + 1,
      ...(cursor
        ? {
            cursor: { id: cursor },
            skip: 1, // Skip the cursor itself
          }
        : {}),
      include: {
        author: { select: { id: true, email: true, name: true } },
        team: { select: { id: true, name: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });

    const hasMore = notes.length > take;
    const items = hasMore ? notes.slice(0, take) : notes;
    const nextCursor = hasMore ? items[items.length - 1].id : null;

    return {
      data: items,
      pagination: {
        nextCursor,
        hasMore,
        limit,
      },
    };
  });

  // ── GET NOTE BY ID ──────────────────────────────────────────────────
  server.get('/notes/:id', {
    schema: {
      params: NoteParams,
      description: 'Retrieve a single note by its ID (access-controlled)',
      tags: ['Notes'],
    },
  }, async (request, reply) => {
    const { id } = request.params;

    const note = await prisma.note.findUnique({
      where: { id },
      include: {
        author: { select: { id: true, email: true, name: true } },
        team: { select: { id: true, name: true } },
      },
    });

    if (!note) {
      return reply.code(404).send({
        error: 'Not Found',
        message: `Note with id "${id}" not found.`,
      });
    }

    // Access control: caller must be the author (personal) or a team member (shared)
    if (!(await canAccessNote(request.callerId, note))) {
      return reply.code(403).send({
        error: 'Forbidden',
        message: 'You do not have access to this note.',
      });
    }

    return note;
  });

  // ── GET NOTE REVISION HISTORY ───────────────────────────────────────
  server.get('/notes/:id/history', {
    schema: {
      params: NoteParams,
      description: 'Retrieve the revision audit trail for a note, ordered by version descending',
      tags: ['Notes'],
    },
  }, async (request, reply) => {
    const { id } = request.params;

    const note = await prisma.note.findUnique({ where: { id } });
    if (!note) {
      return reply.code(404).send({
        error: 'Not Found',
        message: `Note with id "${id}" not found.`,
      });
    }

    // Access control
    if (!(await canAccessNote(request.callerId, note))) {
      return reply.code(403).send({
        error: 'Forbidden',
        message: 'You do not have access to this note.',
      });
    }

    const revisions = await prisma.noteRevision.findMany({
      where: { noteId: id },
      include: {
        editor: { select: { id: true, email: true, name: true } },
      },
      orderBy: { version: 'desc' },
    });

    return {
      noteId: id,
      currentVersion: note.version,
      revisions,
    };
  });

  // ── UPDATE NOTE (Optimistic Concurrency Control + Revision Snapshot) ──
  server.put('/notes/:id', {
    schema: {
      params: NoteParams,
      body: UpdateNoteBody,
      description:
        'Update a note. Requires the current `version` number for OCC. ' +
        'Upon successful update, captures a revision snapshot into history. ' +
        'Set `teamId` to share/unshare the note (null = personal). ' +
        'Only the author or a team ADMIN can unshare a team note or move it to another team.',
      tags: ['Notes'],
    },
  }, async (request, reply) => {
    const { id } = request.params;
    const { title, content, tags, version, editorId, teamId } = request.body;
    const callerId = request.callerId;

    try {
      // The caller is always the editor (you can only make edits as yourself)
      if (editorId && editorId !== callerId) {
        return reply.code(403).send({
          error: 'Forbidden',
          message: 'You can only edit notes as yourself (editorId must be your own user ID).',
        });
      }

      // If changing teamId, validate the team exists and caller is a member
      if (teamId !== undefined && teamId !== null) {
        const team = await prisma.team.findUnique({ where: { id: teamId } });
        if (!team) {
          return reply.code(404).send({
            error: 'Not Found',
            message: `Team with id "${teamId}" not found.`,
          });
        }
        if (!(await isTeamMember(callerId, teamId))) {
          return reply.code(403).send({
            error: 'Forbidden',
            message: 'You must be a member of the target team to share a note there.',
          });
        }
      }

      // Perform atomic read + conditional update + revision creation in a transaction
      const updateResult = await prisma.$transaction(async (tx) => {
        // 1. Read the current note INSIDE the transaction for snapshot safety
        const currentNote = await tx.note.findUnique({ where: { id } });
        if (!currentNote) {
          return { status: 'not_found' as const };
        }

        // Access control: caller must be the author (personal) or a team member (shared)
        const hasAccess = await canAccessNote(callerId, currentNote);
        if (!hasAccess) {
          return { status: 'forbidden' as const };
        }

        // Taking a note away from its team needs more than membership:
        // only the author or an ADMIN of that team may unshare or move it
        const leavesTeam =
          currentNote.teamId !== null && teamId !== undefined && teamId !== currentNote.teamId;
        if (
          leavesTeam &&
          currentNote.authorId !== callerId &&
          !(await isTeamAdmin(callerId, currentNote.teamId!))
        ) {
          return { status: 'cannot_leave_team' as const };
        }

        // Detect no-op: if nothing actually changed, skip the update
        const effectiveTitle = title !== undefined ? title : currentNote.title;
        const effectiveContent = content !== undefined ? content : currentNote.content;
        const effectiveTags = tags !== undefined ? tags : currentNote.tags;
        const effectiveTeamId = teamId !== undefined ? teamId : currentNote.teamId;

        const isNoOp =
          effectiveTitle === currentNote.title &&
          effectiveContent === currentNote.content &&
          JSON.stringify(effectiveTags) === JSON.stringify(currentNote.tags) &&
          effectiveTeamId === currentNote.teamId;

        if (isNoOp) {
          // Return current note without bumping version or writing a revision
          const freshNote = await tx.note.findUniqueOrThrow({
            where: { id },
            include: {
              author: { select: { id: true, email: true, name: true } },
              team: { select: { id: true, name: true } },
            },
          });
          return { status: 'no_op' as const, data: freshNote };
        }

        // 2. Atomic OCC update — only affects rows matching the expected version
        const updateData: Record<string, any> = {
          ...(title !== undefined && { title }),
          ...(content !== undefined && { content }),
          ...(tags !== undefined && { tags }),
          ...(teamId !== undefined && { teamId }),
          version: { increment: 1 },
        };

        const updatedCount = await tx.note.updateMany({
          where: { id, version },
          data: updateData,
        });

        if (updatedCount.count === 0) {
          return { status: 'conflict' as const };
        }

        // 3. Save prior snapshot in note_revisions
        await tx.noteRevision.create({
          data: {
            noteId: id,
            version: currentNote.version,
            title: currentNote.title,
            content: currentNote.content,
            tags: currentNote.tags,
            editorId: callerId,
          },
        });

        // 4. Fetch refreshed note record
        const updatedNote = await tx.note.findUniqueOrThrow({
          where: { id },
          include: {
            author: { select: { id: true, email: true, name: true } },
            team: { select: { id: true, name: true } },
          },
        });

        return { status: 'ok' as const, data: updatedNote };
      });

      switch (updateResult.status) {
        case 'not_found':
          return reply.code(404).send({
            error: 'Not Found',
            message: `Note with id "${id}" not found.`,
          });
        case 'forbidden':
          return reply.code(403).send({
            error: 'Forbidden',
            message: 'You do not have access to this note.',
          });
        case 'cannot_leave_team':
          return reply.code(403).send({
            error: 'Forbidden',
            message: 'Only the author or a team ADMIN can unshare this note or move it to another team.',
          });
        case 'conflict':
          return reply.code(409).send({
            error: 'Conflict',
            message:
              'This note has been modified by another user. ' +
              'Please fetch the latest version and retry.',
          });
        case 'no_op':
          return { message: 'No changes detected', data: updateResult.data };
        case 'ok':
          return { message: 'Note updated successfully', data: updateResult.data };
      }
    } catch (error) {
      request.log.error(error);
      return reply.code(500).send({ error: 'Internal Server Error' });
    }
  });

  // ── DELETE NOTE ─────────────────────────────────────────────────────
  server.delete('/notes/:id', {
    schema: {
      params: NoteParams,
      description:
        'Delete a note and its revision history. ' +
        'Only the author or a team ADMIN can delete a team note.',
      tags: ['Notes'],
    },
  }, async (request, reply) => {
    const { id } = request.params;

    const note = await prisma.note.findUnique({ where: { id } });
    if (!note) {
      return reply.code(404).send({
        error: 'Not Found',
        message: `Note with id "${id}" not found.`,
      });
    }

    // Access control: caller must be the author (personal) or a team member (shared)
    if (!(await canAccessNote(request.callerId, note))) {
      return reply.code(403).send({
        error: 'Forbidden',
        message: 'You do not have access to this note.',
      });
    }

    // Deleting a team note also deletes its history, so it needs more than
    // membership: only the author or an ADMIN of that team may do it
    if (
      note.teamId !== null &&
      note.authorId !== request.callerId &&
      !(await isTeamAdmin(request.callerId, note.teamId))
    ) {
      return reply.code(403).send({
        error: 'Forbidden',
        message: 'Only the author or a team ADMIN can delete this note.',
      });
    }

    await prisma.note.delete({ where: { id } });
    return reply.code(204).send();
  });
}
