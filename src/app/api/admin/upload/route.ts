import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export async function POST(request: Request) {
  try {
    const { isAdmin, supabase } = await checkAdmin();

    if (!isAdmin || !supabase) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    const folder = formData.get("folder") as string | null;

    if (!file) {
      return NextResponse.json({ error: "No file provided" }, { status: 400 });
    }

    // Validate file type (the extension is derived from it, never from the
    // client-supplied file name)
    const EXTENSIONS: Record<string, string> = {
      "image/jpeg": "jpg",
      "image/png":  "png",
      "image/webp": "webp",
      "image/gif":  "gif",
    };
    if (!Object.prototype.hasOwnProperty.call(EXTENSIONS, file.type)) {
      return NextResponse.json(
        { error: "Invalid file type. Allowed: jpeg, png, webp, gif" },
        { status: 400 }
      );
    }

    // Validate file size (5MB max)
    const maxSize = 5 * 1024 * 1024;
    if (file.size > maxSize) {
      return NextResponse.json(
        { error: "File too large. Max size: 5MB" },
        { status: 400 }
      );
    }

    // L2-07: the bytes must match the declared type (magic numbers), so a
    // non-image file cannot be stored under an image MIME type.
    if (!matchesImageSignature(file.type, new Uint8Array(await file.slice(0, 16).arrayBuffer()))) {
      return NextResponse.json(
        { error: "File content does not match its type" },
        { status: 400 }
      );
    }

    // Folder: a single safe segment (no "..", no "/"), defaults to uploads
    const safeFolder = folder && /^[a-z0-9_-]{1,40}$/i.test(folder) ? folder : "uploads";
    const extension = EXTENSIONS[file.type];
    const uniqueId = crypto.randomUUID();
    const fileName = `${safeFolder}/${uniqueId}.${extension}`;

    // Convert file to buffer
    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);

    // Upload to Supabase Storage
    const { data, error } = await supabase.storage
      .from("images")
      .upload(fileName, buffer, {
        contentType: file.type,
        upsert: false,
      });

    if (error) {
      console.error("Storage upload error:", { name: error.name });
      return NextResponse.json(
        { error: "Failed to upload image" },
        { status: 500 }
      );
    }

    // Get public URL
    const { data: urlData } = supabase.storage
      .from("images")
      .getPublicUrl(fileName);

    return NextResponse.json({
      success: true,
      url: urlData.publicUrl,
      path: data.path,
    });
  } catch (error) {
    console.error("Upload error:", error);
    return NextResponse.json(
      { error: "Failed to process upload" },
      { status: 500 }
    );
  }
}

// DELETE: Delete an image
export async function DELETE(request: Request) {
  try {
    const { isAdmin, supabase } = await checkAdmin();

    if (!isAdmin || !supabase) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const path = searchParams.get("path");

    // Only paths produced by POST: <folder>/<uuid>.<ext>
    if (!path || !/^[a-z0-9_-]{1,40}\/[0-9a-f-]{36}\.(jpg|png|webp|gif|jpeg)$/i.test(path)) {
      return NextResponse.json({ error: "Invalid path" }, { status: 400 });
    }

    const { error } = await supabase.storage.from("images").remove([path]);

    if (error) {
      console.error("Storage delete error:", { name: error.name });
      return NextResponse.json(
        { error: "Failed to delete image" },
        { status: 500 }
      );
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Delete error:", error);
    return NextResponse.json(
      { error: "Failed to delete image" },
      { status: 500 }
    );
  }
}

/** Magic-number check for the 4 accepted image types. */
function matchesImageSignature(mime: string, b: Uint8Array): boolean {
  const starts = (sig: number[], offset = 0) =>
    b.length >= offset + sig.length && sig.every((v, i) => b[offset + i] === v);
  switch (mime) {
    case "image/jpeg":
      return starts([0xff, 0xd8, 0xff]);
    case "image/png":
      return starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/gif":
      // "GIF87a" or "GIF89a"
      return starts([0x47, 0x49, 0x46, 0x38]) && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61;
    case "image/webp":
      // "RIFF" .... "WEBP"
      return starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8);
    default:
      return false;
  }
}

async function checkAdmin() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { isAdmin: false, user: null, supabase };
  }

  const { data: userData } = await supabase
    .from("users")
    .select("role, is_blocked")
    .eq("id", user.id)
    .single();

  // Storage RLS (20261203100500) also requires is_admin(), which excludes
  // blocked admins: same rule here for a clear 403.
  return { isAdmin: userData?.role === "admin" && userData?.is_blocked === false, user, supabase };
}
