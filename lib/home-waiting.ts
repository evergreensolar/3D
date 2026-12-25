// What is waiting on this person: the number on the phone's menu button and the "waiting on you" card on Home.
import { cache } from "react";
import type { Prisma, User } from "@prisma/client";
import { db } from "@/lib/db";
import { designRequestScopeFor } from "@/lib/erp/assign";
import { projectScope } from "@/lib/scope";

/** Design requests from PVERP still waiting for a designer. */
export const REQUEST_QUEUE = ["RECEIVED", "ROUTED_TO_HUMAN", "AI_DRAFT_READY"] as const;
/** A design that has been ready this long and was not sent to the customer needs a look. */
export const UNSENT_MS = 2 * 86400000;

/** Open customer comments, failed versions, designs not sent and design requests. Asked once per request (the layout
 *  and Home both need it). */
export const designWaiting = cache(async (user: User) => {
  const scope: Prisma.ProjectWhereInput = await projectScope(user);
  const [openComments, failed, unsent, requests] = await Promise.all([
    db.comment.groupBy({ by: ["projectId"], where: { parentId: null, resolvedAt: null, authorType: "CUSTOMER", project: scope }, _count: { _all: true } }),
    db.designVersion.findMany({ where: { status: "FAILED", project: scope }, select: { projectId: true, number: true }, orderBy: { createdAt: "desc" }, take: 5 }),
    db.project.count({ where: { ...scope, status: "UPLOADED", createdAt: { lt: new Date(Date.now() - UNSENT_MS) } } }),
    db.surveyRequest.count({ where: { status: { in: [...REQUEST_QUEUE] }, ...designRequestScopeFor(user) } }),
  ]);
  return { openComments, failed, unsent, requests, total: openComments.length + failed.length + unsent + requests };
});

/** A salesperson's (or channel partner's) quotations the customer changed or sent back. */
export const salesWaiting = cache((userId: string) => db.quote3D.count({ where: { createdById: userId, status: { in: ["CUSTOMER_EDITED", "SUBMITTED"] } } }));
