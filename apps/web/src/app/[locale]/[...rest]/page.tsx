import { notFound } from 'next/navigation';

/** Any other address: the "not found" page, inside the site's own frame. */
export default function UnknownPage() {
  notFound();
}
