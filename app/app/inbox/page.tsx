import { redirect } from 'next/navigation';

// The inbox is now the tree on the Chief of staff page, where a task
// waiting on the person has a dot.
export default function Inbox() {
  redirect('/');
}
