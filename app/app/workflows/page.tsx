import { redirect } from 'next/navigation';

// Workflows are for the agents (GET /api/recipes), not the person.
export default function Workflows() {
  redirect('/');
}
