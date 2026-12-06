"use client";

import { useEffect, useId, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { errorProps, focusFirstInvalid } from "@/lib/formErrors";
import { StatusMessage } from "@/components/ui/StatusMessage";

type User = {
  id: string;
  username: string;
  email: string | null;
  householdId: string;
  isAdmin: boolean;
  createdAtUTC: string;
};

type Household = {
  id: string;
  name: string;
};

type EditState = {
  username: string;
  email: string;
  password: string;
  householdId: string;
  isAdmin: boolean;
};

// ── Admin view ────────────────────────────────────────────────────────────────

function AdminUserManager({
  currentUserId,
  households,
}: {
  currentUserId: string;
  households: Household[];
}) {
  const { replaceToken } = useAuth();
  const [users, setUsers] = useState<User[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editState, setEditState] = useState<EditState | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Create form state
  const [newUsername, setNewUsername] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newHouseholdId, setNewHouseholdId] = useState(households[0]?.id ?? "");
  const [newIsAdmin, setNewIsAdmin] = useState(false);
  const [createErrors, setCreateErrors] = useState<{
    username?: string;
    password?: string;
    household?: string;
  }>({});
  const createFormRef = useRef<HTMLFormElement>(null);
  const editFormId = useId();
  const fieldId = useId();

  async function loadUsers() {
    const rows = await apiFetch<User[]>("/users");
    setUsers(rows);
  }

  useEffect(() => {
    void loadUsers();
  }, []);

  function flash(msg: string | null, isError = false) {
    if (isError) {
      setError(msg);
      setMessage(null);
    } else {
      setMessage(msg);
      setError(null);
    }
  }

  function startEdit(user: User) {
    setEditingId(user.id);
    // Guard against stale/orphaned householdId — if the user's current
    // householdId isn't in the available households list, fall back to
    // the first household so the form always submits a valid ID.
    const validHouseholdId =
      households.find((h) => h.id === user.householdId)?.id ??
      households[0]?.id ??
      user.householdId;
    setEditState({
      username: user.username,
      email: user.email ?? "",
      password: "",
      householdId: validHouseholdId,
      isAdmin: user.isAdmin,
    });
  }

  function cancelEdit() {
    setEditingId(null);
    setEditState(null);
  }

  async function saveEdit(userId: string) {
    if (!editState) return;
    flash(null);
    try {
      const body: Record<string, unknown> = {
        username: editState.username,
        // An emptied field removes the address.
        email: editState.email.trim() || null,
        householdId: editState.householdId,
        isAdmin: editState.isAdmin,
      };
      if (editState.password) body.password = editState.password;

      const updated = await apiFetch<{
        token?: string;
        id: string;
        username: string;
        email: string;
        householdId: string;
        isAdmin: boolean;
      }>(`/users/${userId}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      if (updated.token) {
        replaceToken(updated.token, {
          id: updated.id,
          username: updated.username,
          email: updated.email,
          householdId: updated.householdId,
          isAdmin: updated.isAdmin,
        });
      }
      flash("User updated.");
      cancelEdit();
      await loadUsers();
    } catch (e) {
      flash(e instanceof Error ? e.message : "Failed to update user.", true);
    }
  }

  async function archiveUser(userId: string, username: string) {
    if (!confirm(`Archive user "${username}"? They will no longer be able to log in.`)) return;
    flash(null);
    try {
      await apiFetch(`/users/${userId}`, { method: "DELETE" });
      flash(`User "${username}" archived.`);
      await loadUsers();
    } catch (e) {
      flash(e instanceof Error ? e.message : "Failed to archive user.", true);
    }
  }

  async function createUser() {
    flash(null);
    const errs: { username?: string; password?: string; household?: string } = {};
    if (!newUsername.trim()) errs.username = "Username is required.";
    if (!newPassword) errs.password = "Password is required.";
    else if (newPassword.length < 8) errs.password = "Password must be at least 8 characters.";
    if (!newHouseholdId) errs.household = "Please select a household.";
    setCreateErrors(errs);
    const firstError = errs.username ?? errs.password ?? errs.household;
    if (firstError) {
      flash(firstError, true);
      focusFirstInvalid(createFormRef.current);
      return;
    }

    try {
      await apiFetch("/users", {
        method: "POST",
        body: JSON.stringify({
          username: newUsername.trim(),
          email: newEmail.trim() || undefined,
          password: newPassword,
          householdId: newHouseholdId,
          isAdmin: newIsAdmin,
        }),
      });
      setNewUsername("");
      setNewEmail("");
      setNewPassword("");
      setNewIsAdmin(false);
      setCreateErrors({});
      flash("User created.");
      await loadUsers();
    } catch (e) {
      flash(e instanceof Error ? e.message : "Failed to create user.", true);
    }
  }

  const householdName = (id: string) => households.find((h) => h.id === id)?.name ?? id;

  return (
    <div className="rounded-lg border border-border bg-card p-4 space-y-4">
      <h3 className="text-sm font-semibold uppercase tracking-wide text-foreground">
        Users (Admin)
      </h3>

      <StatusMessage
        message={message}
        visible
        className="text-sm text-emerald-700 dark:text-emerald-400"
      />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {/* Edit form: the inline edit row's controls attach to it via the form attribute */}
      {editingId && editState && (
        <form
          id={editFormId}
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void saveEdit(editingId);
          }}
        />
      )}

      {/* User table */}
      <div className="rounded-lg border border-border overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left px-4 py-2">Username</th>
              <th className="text-left px-4 py-2">Email</th>
              <th className="text-left px-4 py-2">Household</th>
              <th className="text-left px-4 py-2">Role</th>
              <th className="text-left px-4 py-2">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {users.map((user) =>
              editingId === user.id && editState ? (
                <tr key={user.id} className="bg-muted/30">
                  <td className="px-3 py-2">
                    <input
                      form={editFormId}
                      name="username"
                      aria-label="Username"
                      autoComplete="off"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      value={editState.username}
                      onChange={(e) => setEditState({ ...editState, username: e.target.value })}
                      className="w-full rounded border border-border bg-background px-2 py-1 text-sm"
                    />
                  </td>
                  <td className="px-3 py-2">
                    <input
                      form={editFormId}
                      name="email"
                      type="email"
                      aria-label="Email"
                      autoComplete="off"
                      value={editState.email}
                      onChange={(e) => setEditState({ ...editState, email: e.target.value })}
                      placeholder="email (optional)"
                      className="w-full rounded border border-border bg-background px-2 py-1 text-sm"
                    />
                  </td>
                  <td className="px-3 py-2">
                    <select
                      form={editFormId}
                      name="householdId"
                      aria-label="Household"
                      value={editState.householdId}
                      onChange={(e) => setEditState({ ...editState, householdId: e.target.value })}
                      className="w-full rounded border border-border bg-background px-2 py-1 text-sm"
                    >
                      {households.map((h) => (
                        <option key={h.id} value={h.id}>
                          {h.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-3 py-2">
                    <label className="flex items-center gap-1.5 text-xs cursor-pointer">
                      <input
                        form={editFormId}
                        name="isAdmin"
                        type="checkbox"
                        checked={editState.isAdmin}
                        onChange={(e) => setEditState({ ...editState, isAdmin: e.target.checked })}
                        className="rounded"
                      />
                      Admin
                    </label>
                  </td>
                  <td className="px-3 py-2 space-y-1.5">
                    <input
                      form={editFormId}
                      name="password"
                      aria-label="New password"
                      autoComplete="new-password"
                      value={editState.password}
                      onChange={(e) => setEditState({ ...editState, password: e.target.value })}
                      type="password"
                      placeholder="new password (optional)"
                      className="w-full rounded border border-border bg-background px-2 py-1 text-xs"
                    />
                    <div className="flex gap-2">
                      <button
                        type="submit"
                        form={editFormId}
                        className="rounded bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={cancelEdit}
                        className="rounded border border-border px-3 py-1 text-xs"
                      >
                        Cancel
                      </button>
                    </div>
                  </td>
                </tr>
              ) : (
                <tr key={user.id}>
                  <td className="px-4 py-2.5 font-medium">{user.username}</td>
                  <td className="px-4 py-2.5 text-foreground">{user.email ?? "—"}</td>
                  <td className="px-4 py-2.5">{householdName(user.householdId)}</td>
                  <td className="px-4 py-2.5">
                    {user.isAdmin ? (
                      <span className="rounded-full bg-primary/20 px-2 py-0.5 text-xs font-semibold text-primary">
                        Admin
                      </span>
                    ) : (
                      <span className="text-foreground text-xs">User</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 flex gap-2">
                    <button
                      type="button"
                      onClick={() => startEdit(user)}
                      className="rounded border border-border px-2 py-1 text-xs hover:bg-accent"
                    >
                      Edit
                    </button>
                    {user.id !== currentUserId && (
                      <button
                        type="button"
                        onClick={() => void archiveUser(user.id, user.username)}
                        className="rounded border border-destructive px-2 py-1 text-xs text-destructive hover:bg-destructive/10"
                      >
                        Archive
                      </button>
                    )}
                  </td>
                </tr>
              )
            )}
            {users.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-4 text-center text-sm text-foreground">
                  No users found.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Create user form */}
      <form
        ref={createFormRef}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void createUser();
        }}
        className="rounded-lg border border-border bg-muted/20 p-4 space-y-3"
      >
        <h4 className="text-xs font-semibold uppercase tracking-wide text-foreground">
          Create User
        </h4>
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
          <div className="space-y-1">
            <label className="block space-y-1">
              <span className="block text-xs font-bold uppercase tracking-wide text-primary">
                Username <span aria-hidden="true">*</span>
              </span>
              <input
                name="username"
                required
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                {...errorProps(`${fieldId}-username-error`, createErrors.username)}
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="alice"
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
              />
            </label>
            {createErrors.username && (
              <span id={`${fieldId}-username-error`} className="block text-xs text-destructive">
                {createErrors.username}
              </span>
            )}
          </div>
          <label className="space-y-1">
            <span className="block text-xs font-bold uppercase tracking-wide text-primary">
              Email
            </span>
            <input
              name="email"
              type="email"
              autoComplete="off"
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="alice@example.com"
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
            />
          </label>
          <div className="space-y-1">
            <label className="block space-y-1">
              <span className="block text-xs font-bold uppercase tracking-wide text-primary">
                Password <span aria-hidden="true">*</span>
              </span>
              <input
                name="password"
                type="password"
                required
                autoComplete="new-password"
                {...errorProps(`${fieldId}-password-error`, createErrors.password)}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="min 8 chars"
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
              />
            </label>
            {createErrors.password && (
              <span id={`${fieldId}-password-error`} className="block text-xs text-destructive">
                {createErrors.password}
              </span>
            )}
          </div>
          <div className="space-y-1">
            <label className="block space-y-1">
              <span className="block text-xs font-bold uppercase tracking-wide text-primary">
                Household
              </span>
              <select
                name="householdId"
                {...errorProps(`${fieldId}-household-error`, createErrors.household)}
                value={newHouseholdId}
                onChange={(e) => setNewHouseholdId(e.target.value)}
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
              >
                {households.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}
                  </option>
                ))}
              </select>
            </label>
            {createErrors.household && (
              <span id={`${fieldId}-household-error`} className="block text-xs text-destructive">
                {createErrors.household}
              </span>
            )}
          </div>
          <label className="flex items-center gap-2 pt-5 cursor-pointer">
            <input
              name="isAdmin"
              type="checkbox"
              checked={newIsAdmin}
              onChange={(e) => setNewIsAdmin(e.target.checked)}
              className="rounded"
            />
            <span className="text-sm">Admin</span>
          </label>
          <div className="flex items-end">
            <button
              type="submit"
              className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground w-full"
            >
              Create User
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

// ── Self-service / profile view ───────────────────────────────────────────────

function MyProfileEditor({ me }: { me: User }) {
  const { replaceToken } = useAuth();
  const [email, setEmail] = useState(me.email ?? "");
  const [username, setUsername] = useState(me.username);
  const [currentPassword, setCurrentPassword] = useState("");
  const [password, setPassword] = useState("");
  // Last saved sign-in details; `me` may not refresh after a save.
  const [saved, setSaved] = useState({ username: me.username, email: me.email ?? null });
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ password?: string; currentPassword?: string }>(
    {}
  );
  const formRef = useRef<HTMLFormElement>(null);
  const fieldId = useId();

  async function save() {
    setMessage(null);
    setError(null);
    const errs: { password?: string; currentPassword?: string } = {};
    if (password && password.length < 8) {
      errs.password = "Password must be at least 8 characters.";
    }
    // An emptied email field removes the address (sent as null).
    const emailChanged = (email.trim() || null) !== (saved.email?.trim() || null);
    // The API asks for the current password before it changes any sign-in
    // detail: username, email or password.
    const credentialsChanged =
      Boolean(password) ||
      username.trim() !== saved.username ||
      emailChanged;
    if (credentialsChanged && !currentPassword) {
      errs.currentPassword = "Enter your current password to change your username, email or password.";
    }
    setFieldErrors(errs);
    const firstError = errs.password ?? errs.currentPassword;
    if (firstError) {
      setError(firstError);
      focusFirstInvalid(formRef.current);
      return;
    }
    try {
      const body: Record<string, unknown> = { username: username.trim() };
      if (emailChanged) body.email = email.trim() || null;
      if (password) body.password = password;
      if (credentialsChanged) body.currentPassword = currentPassword;

      const updated = await apiFetch<{
        token?: string;
        id: string;
        username: string;
        email: string;
        householdId: string;
        isAdmin: boolean;
      }>("/users/me", {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      if (updated.token) {
        replaceToken(updated.token, {
          id: updated.id,
          username: updated.username,
          email: updated.email,
          householdId: updated.householdId,
          isAdmin: updated.isAdmin,
        });
      }
      setSaved({ username: updated.username, email: updated.email ?? null });
      setPassword("");
      setCurrentPassword("");
      setMessage("Profile updated.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update profile.");
    }
  }

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      className="rounded-lg border border-border bg-card p-4 space-y-4"
    >
      <h3 className="text-sm font-semibold uppercase tracking-wide text-foreground">My Profile</h3>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <label className="space-y-1">
          <span className="block text-xs font-bold uppercase tracking-wide text-primary">
            Username
          </span>
          <input
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className="w-full rounded-md border border-border bg-muted px-3 py-2 text-sm"
          />
        </label>
        <label className="space-y-1">
          <span className="block text-xs font-bold uppercase tracking-wide text-primary">
            Email
          </span>
          <input
            name="email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="optional"
            className="w-full rounded-md border border-border bg-muted px-3 py-2 text-sm"
          />
        </label>
        <div className="space-y-1">
          <label className="block space-y-1">
            <span className="block text-xs font-bold uppercase tracking-wide text-primary">
              Current Password
            </span>
            <input
              name="currentPassword"
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              autoComplete="current-password"
              {...errorProps(`${fieldId}-current-error`, fieldErrors.currentPassword)}
              placeholder="required to change username, email or password"
              className="w-full rounded-md border border-border bg-muted px-3 py-2 text-sm"
            />
          </label>
          {fieldErrors.currentPassword && (
            <span id={`${fieldId}-current-error`} className="block text-xs text-destructive">
              {fieldErrors.currentPassword}
            </span>
          )}
        </div>
        <div className="space-y-1">
          <label className="block space-y-1">
            <span className="block text-xs font-bold uppercase tracking-wide text-primary">
              New Password
            </span>
            <input
              name="password"
              type="password"
              autoComplete="new-password"
              {...errorProps(`${fieldId}-password-error`, fieldErrors.password)}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="leave blank to keep current"
              className="w-full rounded-md border border-border bg-muted px-3 py-2 text-sm"
            />
          </label>
          {fieldErrors.password && (
            <span id={`${fieldId}-password-error`} className="block text-xs text-destructive">
              {fieldErrors.password}
            </span>
          )}
        </div>
      </div>
      <button
        type="submit"
        className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
      >
        Save Profile
      </button>
      <StatusMessage
        message={message}
        visible
        className="text-sm text-emerald-700 dark:text-emerald-400"
      />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

// ── Root component ────────────────────────────────────────────────────────────

export function UserManager() {
  const [isAdmin, setIsAdmin] = useState(false);
  const [me, setMe] = useState<User | null>(null);
  const [households, setHouseholds] = useState<Household[]>([]);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    async function bootstrap() {
      try {
        // Always load own profile — available to all authenticated users
        const myProfile = await apiFetch<User>("/users/me");
        setMe(myProfile);

        if (myProfile.isAdmin) {
          // Admin: also load all households for dropdowns
          try {
            const allHouseholds = await apiFetch<Household[]>("/households");
            setHouseholds(allHouseholds);
          } catch {
            // Fallback: at least expose own household
            setHouseholds([{ id: myProfile.householdId, name: "Current household" }]);
          }
          setIsAdmin(true);
        }
      } catch {
        // If /users/me 401s or fails entirely, hide the section
      }
      setReady(true);
    }
    void bootstrap();
  }, []);

  if (!ready || !me) return null;

  return (
    <div className="space-y-4">
      {isAdmin && <AdminUserManager currentUserId={me.id} households={households} />}
      <MyProfileEditor me={me} />
    </div>
  );
}
