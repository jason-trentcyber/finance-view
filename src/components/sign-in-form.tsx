"use client";

import { useActionState } from "react";
import { signInAction, type SignInState } from "@/auth/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const NO_ERROR: SignInState = {};

export function SignInForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState(signInAction, NO_ERROR);
  return (
    <form action={action} className="grid gap-5" data-testid="sign-in-form">
      <input type="hidden" name="next" value={next} />
      <div className="grid gap-2">
        <Label htmlFor="username">Username</Label>
        <Input id="username" name="username" defaultValue={state.username} className="h-11 md:text-base" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={64} required autoFocus={!state.error} />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="password">Password</Label>
        <Input id="password" name="password" type="password" className="h-11 md:text-base" autoComplete="current-password" maxLength={1024} required autoFocus={Boolean(state.error)} />
      </div>
      {state.error ? (
        <p role="alert" className="text-sm text-destructive" data-testid="sign-in-error">
          {state.error}
        </p>
      ) : null}
      <Button type="submit" size="lg" className="h-11 text-base" disabled={pending}>
        {pending ? "Signing in" : "Sign in"}
      </Button>
    </form>
  );
}
