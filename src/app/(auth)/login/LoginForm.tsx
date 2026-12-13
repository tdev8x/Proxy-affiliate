"use client";

import { useActionState } from "react";

import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";

import { loginAction } from "./actions";
import type { LoginState } from "./login-state";

const INITIAL_STATE: LoginState = { error: "" };

export interface LoginFormProps {
  readonly next: string;
  readonly defaultEmail: string;
}

export function LoginForm({ next, defaultEmail }: LoginFormProps) {
  const [state, formAction, pending] = useActionState(loginAction, INITIAL_STATE);

  return (
    // noValidate is deliberately absent: native required validation stays on, and the
    // Server Action re-validates regardless of what the browser did.
    <form action={formAction} className="flex flex-col gap-4">
      <Field label="Email" htmlFor="email" required>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          defaultValue={defaultEmail}
          placeholder="owner@example.com"
          required
          aria-describedby={state.error.length > 0 ? "login-error" : undefined}
        />
      </Field>

      <Field label="Mật khẩu" htmlFor="password" required>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          aria-describedby={state.error.length > 0 ? "login-error" : undefined}
        />
      </Field>

      {state.error.length > 0 ? (
        <p id="login-error" role="alert" className="text-xs text-danger-onSurface">
          {state.error}
        </p>
      ) : null}

      {/* `next` rides on the submit button, so the form keeps exactly two inputs. */}
      <Button type="submit" name="next" value={next} loading={pending}>
        Đăng nhập
      </Button>
    </form>
  );
}
