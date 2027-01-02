import { FastifyInstance } from 'fastify';
import { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  CreateTeamBody,
  TeamParams,
  AddMemberBody,
  RemoveMemberParams,
} from '../schemas/team.schemas.js';
import { prisma } from '../lib/prisma.js';

export async function teamRoutes(app: FastifyInstance) {
  const server = app.withTypeProvider<ZodTypeProvider>();

  // ── CREATE TEAM ─────────────────────────────────────────────────────
  server.post('/teams', {
    schema: {
      body: CreateTeamBody,
      description: 'Create a new team. The caller is automatically added as ADMIN.',
      tags: ['Teams'],
    },
  }, async (request, reply) => {
    const { name, description } = request.body;
    const callerId = request.callerId;

    const existing = await prisma.team.findUnique({ where: { name } });
    if (existing) {
      return reply.code(409).send({
        error: 'Conflict',
        message: `A team named "${name}" already exists.`,
      });
    }

    // Create the team and add the creator as ADMIN in one transaction
    const team = await prisma.$transaction(async (tx) => {
      const newTeam = await tx.team.create({ data: { name, description } });
      await tx.teamMember.create({
        data: { teamId: newTeam.id, userId: callerId, role: 'ADMIN' },
      });
      return newTeam;
    });

    return reply.code(201).send(team);
  });

  // ── LIST TEAMS ──────────────────────────────────────────────────────
  server.get('/teams', {
    schema: {
      description: 'List all teams with member and note counts',
      tags: ['Teams'],
    },
  }, async () => {
    return prisma.team.findMany({
      include: { _count: { select: { members: true, notes: true } } },
      orderBy: { createdAt: 'desc' },
    });
  });

  // ── GET TEAM BY ID ──────────────────────────────────────────────────
  server.get('/teams/:id', {
    schema: {
      params: TeamParams,
      description: 'Get team details including its members (team members only)',
      tags: ['Teams'],
    },
  }, async (request, reply) => {
    const { id } = request.params;

    const team = await prisma.team.findUnique({
      where: { id },
      include: {
        members: {
          include: { user: { select: { id: true, email: true, name: true } } },
          orderBy: { joinedAt: 'asc' },
        },
      },
    });

    if (!team) {
      return reply.code(404).send({
        error: 'Not Found',
        message: `Team with id "${id}" not found.`,
      });
    }

    // The roster includes email addresses, so only the team itself may see it
    if (!team.members.some((member) => member.userId === request.callerId)) {
      return reply.code(403).send({
        error: 'Forbidden',
        message: 'Only members of this team can see its details.',
      });
    }

    return team;
  });

  // ── ADD MEMBER ──────────────────────────────────────────────────────
  server.post('/teams/:id/members', {
    schema: {
      params: TeamParams,
      body: AddMemberBody,
      description: 'Add a user to a team (requires ADMIN role)',
      tags: ['Teams'],
    },
  }, async (request, reply) => {
    const { id: teamId } = request.params;
    const { userId, role } = request.body;
    const callerId = request.callerId;

    // Verify both the team and the user exist before creating the membership
    const [team, user] = await Promise.all([
      prisma.team.findUnique({ where: { id: teamId } }),
      prisma.user.findUnique({ where: { id: userId } }),
    ]);

    if (!team) {
      return reply.code(404).send({
        error: 'Not Found',
        message: `Team with id "${teamId}" not found.`,
      });
    }
    if (!user) {
      return reply.code(404).send({
        error: 'Not Found',
        message: `User with id "${userId}" not found.`,
      });
    }

    // Authorization: caller must be an ADMIN of this team
    const callerMembership = await prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId: callerId } },
    });
    if (!callerMembership || callerMembership.role !== 'ADMIN') {
      return reply.code(403).send({
        error: 'Forbidden',
        message: 'Only team ADMINs can add members.',
      });
    }

    // Guard against duplicate membership
    const existing = await prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId } },
    });
    if (existing) {
      return reply.code(409).send({
        error: 'Conflict',
        message: 'This user is already a member of this team.',
      });
    }

    const member = await prisma.teamMember.create({
      data: { teamId, userId, role },
      include: { user: { select: { id: true, email: true, name: true } } },
    });

    return reply.code(201).send(member);
  });

  // ── REMOVE MEMBER ───────────────────────────────────────────────────
  server.delete('/teams/:id/members/:userId', {
    schema: {
      params: RemoveMemberParams,
      description: 'Remove a user from a team (requires ADMIN role, or self-removal)',
      tags: ['Teams'],
    },
  }, async (request, reply) => {
    const { id: teamId, userId } = request.params;
    const callerId = request.callerId;

    const membership = await prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId } },
    });

    if (!membership) {
      return reply.code(404).send({
        error: 'Not Found',
        message: 'This user is not a member of this team.',
      });
    }

    // Authorization: caller must be ADMIN or removing themselves
    if (callerId !== userId) {
      const callerMembership = await prisma.teamMember.findUnique({
        where: { teamId_userId: { teamId, userId: callerId } },
      });
      if (!callerMembership || callerMembership.role !== 'ADMIN') {
        return reply.code(403).send({
          error: 'Forbidden',
          message: 'Only team ADMINs can remove other members.',
        });
      }
    }

    await prisma.teamMember.delete({
      where: { teamId_userId: { teamId, userId } },
    });

    return reply.code(204).send();
  });
}
