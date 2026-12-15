import { redirect } from "next/navigation";

export default function HomePage() {
  redirect("/dashboard"); // first screen answers "what do I do today?", not a camera box
}
