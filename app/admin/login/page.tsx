const MESSAGES: Record<string, string> = {
  invalid: "Name or password is not right.",
  throttled: "Too many attempts. Try again in a few minutes.",
  unavailable: "Sign-in is unavailable right now.",
};

export default async function Login({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <main style={{ fontFamily: "system-ui", maxWidth: 360, margin: "10vh auto", padding: 16 }}>
      <h1>Forms admin</h1>
      {error && MESSAGES[error] && <p role="alert">{MESSAGES[error]}</p>}
      <form method="post" action="/api/admin/login" style={{ display: "grid", gap: 12 }}>
        <label>Name<br /><input name="name" autoComplete="username" required style={{ width: "100%" }} /></label>
        <label>Password<br /><input name="password" type="password" autoComplete="current-password" required style={{ width: "100%" }} /></label>
        <button type="submit">Sign in</button>
      </form>
    </main>
  );
}
