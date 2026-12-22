// What to install when the app found no account at all.
export function NoAccounts() {
  return (
    <div className="note acst">
      <p className="err">
        <b>No Claude Code or Antigravity CLI found on this Mac.</b>
      </p>
      <p>
        Install Claude Code as its official "Set up Claude Code" page says, then run <code>claude</code> in a terminal and type{' '}
        <code>/login</code>. Gemini is optional: install the Antigravity CLI from Google's official Antigravity page and sign in with{' '}
        <code>agy</code>. Then press Rescan.
      </p>
    </div>
  );
}
