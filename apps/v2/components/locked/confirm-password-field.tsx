"use client";

import { useState } from "react";

import { PasswordField, StepError } from "./lock-bits";

/** The second box for a new password. It says when the two differ: at the
 *  first wrong letter, or once the person is done with a box that is only too
 *  short. */
export function ConfirmPasswordField({
  password,
  value,
  onChange,
  onEnter,
  label,
}: {
  password: string;
  value: string;
  onChange: (value: string) => void;
  onEnter: () => void;
  label: string;
}) {
  const [done, setDone] = useState(false);
  const differs =
    value.length > 0 &&
    value !== password &&
    (done || !password.startsWith(value));

  return (
    <div>
      <PasswordField
        label={label}
        placeholder="Enter the password again"
        value={value}
        onChange={onChange}
        onFocus={() => setDone(false)}
        onBlur={() => setDone(true)}
        onEnter={() => {
          setDone(true);
          onEnter();
        }}
        invalid={differs}
      />
      <StepError>{differs && "The two passwords are not the same."}</StepError>
    </div>
  );
}
