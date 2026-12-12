import { revalidatePath, revalidateTag } from "next/cache";

/** Invalidate cached public pages after a job changes. */
export async function invalidatePublic(slugs: string[]) {
  revalidateTag("jobs");
  for (const s of slugs) revalidatePath(`/jobs/${s}`);
  revalidatePath("/");
}
