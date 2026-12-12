import { redirect } from "next/navigation";
import { userCount } from "@crm/core";
import { LoginForm } from "./form";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  if ((await userCount()) === 0) redirect("/setup");
  return <LoginForm />;
}
