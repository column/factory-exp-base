import { redirect } from 'next/navigation';

// The briefing is now the inbox.
export default function Briefing() {
  redirect('/inbox');
}
