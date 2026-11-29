import { getPrisma } from "@codesync/db";
import { roomIdSchema } from "@codesync/shared";
import { requestKick } from "@/lib/history";
import { getRoom, removeMember } from "@/lib/rooms";
import { getCurrentUser } from "@/lib/session";

/** Owner-only: removes a member, disconnects them, and stops them rejoining through the link. */
export async function DELETE(
  _request: Request,
  ctx: RouteContext<"/api/rooms/[id]/members/[userId]">,
) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });

  const { id, userId } = await ctx.params;
  if (!roomIdSchema.safeParse(id).success) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }
  const db = getPrisma();
  const room = await getRoom(db, id);
  if (!room) return Response.json({ error: "not_found" }, { status: 404 });
  if (room.ownerId !== user.id) return Response.json({ error: "owner_only" }, { status: 403 });
  if (userId === user.id) return Response.json({ error: "cannot_remove_owner" }, { status: 400 });

  await removeMember(db, id, userId);
  // Their room token stops working at once (it is only minted for members); this closes the
  // connection they already have.
  const disconnected = await requestKick(id, userId);
  return Response.json({ ok: true, disconnected });
}
