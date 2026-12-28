"use client";

import { useEffect, useRef, useState } from "react";
import { useClerk, useUser } from "@clerk/nextjs";
import { IconLogin2, IconLogout } from "@tabler/icons-react";

import { AuthModal } from "@/components/auth/auth-modal";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useSignOut } from "@/lib/team-context";
import { showToast } from "@/lib/toasts";
import { SavedNameRow } from "./saved-name-row";
import { SettingsCard, SettingsHeader, SettingsRow } from "./settings-rows";

const MAX_PROFILE_IMAGE_BYTES = 5 * 1024 * 1024;

function clerkErrorMessage(err: unknown, fallback: string): string {
  const first = (err as { errors?: { longMessage?: string; message?: string }[] })
    ?.errors?.[0];
  return first?.longMessage ?? first?.message ?? fallback;
}

/** What saving either name has in common. */
const NAME = {
  problem: "Couldn't save your name.",
  explain: clerkErrorMessage,
};

export function AccountSection() {
  const clerk = useClerk();
  const signOut = useSignOut();
  const { user, isLoaded } = useUser();
  const [authOpen, setAuthOpen] = useState(false);

  const photoInputRef = useRef<HTMLInputElement>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);

  useEffect(() => {
    return () => {
      if (photoPreview) URL.revokeObjectURL(photoPreview);
    };
  }, [photoPreview]);

  const name =
    user?.fullName ??
    user?.username ??
    user?.primaryEmailAddress?.emailAddress ??
    "You";
  const email = user?.primaryEmailAddress?.emailAddress;

  const changePhoto = async (file: File) => {
    if (!user) return;
    if (!file.type.startsWith("image/")) {
      showToast("Please choose an image file.");
      return;
    }
    if (file.size > MAX_PROFILE_IMAGE_BYTES) {
      showToast("Image must be 5 MB or smaller.");
      return;
    }

    const preview = URL.createObjectURL(file);
    setPhotoPreview((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return preview;
    });
    setUploadingPhoto(true);

    try {
      await user.setProfileImage({ file });
    } catch (err) {
      setPhotoPreview((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      showToast(clerkErrorMessage(err, "Couldn't change your photo. Try again."));
    } finally {
      setUploadingPhoto(false);
    }
  };

  return (
    <>
      <SettingsHeader
        title="Account"
        description="Your photo, your name, and how you sign in."
      />
      {!isLoaded ? (
        <SettingsCard>
          <div className="flex items-center gap-3 p-4">
            <Skeleton className="size-10 rounded-full" />
            <div className="flex flex-col gap-1.5">
              <Skeleton className="h-3.5 w-28" />
              <Skeleton className="h-3 w-40" />
            </div>
          </div>
        </SettingsCard>
      ) : !user ? (
        <SettingsCard>
          <SettingsRow
            icon={IconLogin2}
            title="You're signed out"
            description="Sign in to see and change your account."
            control={
              <Button variant="secondary" onClick={() => setAuthOpen(true)}>
                Sign in
              </Button>
            }
          />
        </SettingsCard>
      ) : (
        <div className="flex flex-col gap-4">
          <SettingsCard>
            <div className="flex items-center gap-3 p-4">
              <Avatar
                className={`size-10 transition-opacity duration-200 ${
                  uploadingPhoto ? "opacity-50" : ""
                }`}
              >
                <AvatarImage src={photoPreview ?? user.imageUrl} alt="" />
                <AvatarFallback>{name.slice(0, 1).toUpperCase()}</AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">Profile photo</div>
                <p className="mt-0.5 text-[13px]/[18px] text-muted-foreground">
                  JPG, PNG, or WebP. Up to 5 MB.
                </p>
              </div>
              <input
                ref={photoInputRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void changePhoto(file);
                }}
              />
              <Button
                variant="secondary"
                disabled={uploadingPhoto}
                aria-label={uploadingPhoto ? "Uploading photo" : "Change photo"}
                onClick={() => photoInputRef.current?.click()}
              >
                {uploadingPhoto ? "Uploading…" : "Change"}
              </Button>
            </div>
            <SavedNameRow
              {...NAME}
              id={`${user.id}:first-name`}
              label="First name"
              autoComplete="given-name"
              stored={user.firstName ?? ""}
              save={(firstName) => user.update({ firstName })}
            />
            <SavedNameRow
              {...NAME}
              id={`${user.id}:last-name`}
              label="Last name"
              autoComplete="family-name"
              stored={user.lastName ?? ""}
              save={(lastName) => user.update({ lastName })}
            />
            {email && (
              <SettingsRow
                title="Email"
                control={
                  <span className="block max-w-[50vw] text-right text-[13px]/[18px] wrap-anywhere text-muted-foreground sm:max-w-xs">
                    {email}
                  </span>
                }
              />
            )}
            <SettingsRow
              title="Sign-in & security"
              description="Change your email or password, and see the devices you're signed in on."
              control={
                <Button
                  variant="secondary"
                  onClick={() => clerk.openUserProfile()}
                >
                  Manage
                </Button>
              }
            />
          </SettingsCard>
          <SettingsCard>
            <SettingsRow
              title="Log out"
              description="Log out of FES AI on this device."
              control={
                <Button variant="destructive" onClick={signOut}>
                  <IconLogout size={16} />
                  Log out
                </Button>
              }
            />
          </SettingsCard>
        </div>
      )}
      <AuthModal open={authOpen} onOpenChange={setAuthOpen} />
    </>
  );
}
