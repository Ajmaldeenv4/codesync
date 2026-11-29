import { getPrisma } from "@codesync/db";
import { roomIdSchema } from "@codesync/shared";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { getRoom, joinRoom, listRoomMembers } from "@/lib/rooms";
import { getCurrentUser } from "@/lib/session";
import { RoomView } from "./room-view";

export default function RoomPage(props: PageProps<"/room/[id]">) {
  return (
    <Suspense
      fallback={
        <div className="flex flex-1 items-center justify-center text-zinc-500">Opening room…</div>
      }
    >
      <Room params={props.params} />
    </Suspense>
  );
}

async function Room({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!roomIdSchema.safeParse(id).success) notFound();

  const user = await getCurrentUser();
  if (!user) redirect(`/?callbackUrl=${encodeURIComponent(`/room/${id}`)}`);

  const db = getPrisma();
  const room = await getRoom(db, id);
  if (!room) notFound();

  // Anyone signed in with the link may join, unless the owner removed them.
  if (!(await joinRoom(db, room.id, user.id))) notFound();
  const members = await listRoomMembers(db, room.id);

  return (
    <RoomView
      room={{
        id: room.id,
        name: room.name,
        language: room.language,
        isOwner: room.ownerId === user.id,
      }}
      user={user}
      members={members}
      // Read at request time (not inlined at build) so deployments can point anywhere.
      collabUrl={process.env.NEXT_PUBLIC_COLLAB_URL ?? "ws://localhost:1234"}
    />
  );
}
