// Server Component (runs on the Node.js server in Next.js App Router)
export const dynamic = "force-dynamic";

export default async function UsersPage() {
  const res = await fetch("https://api.example.com/users", {
    cache: "no-store"
  });

  if (!res.ok) {
    return (
      <main>
        <h1>Users</h1>
        <p>
          API Error: {res.status} {res.statusText}
        </p>
      </main>
    );
  }

  const data = await res.json();
  const users = data.users ?? [];

  return (
    <main>
      <h1>Users ({users.length})</h1>
      {users.length === 0 ? (
        <p>No users found.</p>
      ) : (
        <ul>
          {users.map((user) => (
            <li key={user.id}>
              {user.name} — {user.role}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
