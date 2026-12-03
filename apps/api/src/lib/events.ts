import nodemailer from 'nodemailer';
import { Prisma } from '@prisma/client';
import { prisma } from '../db';
import { env } from '../env';

export async function audit(actorId: string | null, action: string, entityType: string, entityId: string, data?: Record<string, unknown>) {
  await prisma.auditLog.create({ data: { actorId, action, entityType, entityId, data: (data ?? undefined) as Prisma.InputJsonValue | undefined } });
}

export async function notify(userIds: string[], type: string, payload: Record<string, unknown>) {
  const ids = [...new Set(userIds)];
  if (!ids.length) return;
  await prisma.notification.createMany({ data: ids.map((userId) => ({ userId, type, payload: payload as Prisma.InputJsonValue })) });
}

export async function approverIds(): Promise<string[]> {
  const users = await prisma.user.findMany({
    where: { disabledAt: null, OR: [{ roles: { has: 'approver' } }, { roles: { has: 'admin' } }] },
    select: { id: true },
  });
  return users.map((u) => u.id);
}

const transport = env.smtp.host
  ? nodemailer.createTransport({ host: env.smtp.host, port: env.smtp.port, auth: env.smtp.user ? { user: env.smtp.user, pass: env.smtp.pass } : undefined })
  : null;

/** Sends an email, or logs it when SMTP is not configured. */
export async function sendMail(to: string, subject: string, text: string) {
  if (!transport) {
    console.log(`[mail] (SMTP not configured) To: ${to}\nSubject: ${subject}\n${text}\n`);
    return;
  }
  await transport.sendMail({ from: env.smtp.from, to, subject, text });
}
