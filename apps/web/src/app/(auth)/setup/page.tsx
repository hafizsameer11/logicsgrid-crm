import { redirect } from "next/navigation";
import { userCount } from "@crm/core";
import { SetupForm } from "./form";

export const dynamic = "force-dynamic";

export default async function SetupPage() {
  if ((await userCount()) > 0) redirect("/login");
  return <SetupForm />;
}
