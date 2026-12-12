import { redirect } from 'next/navigation';

// The desk is now the inbox.
export default function Desk() {
  redirect('/inbox');
}
