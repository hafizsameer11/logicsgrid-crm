import "./env";
import { createInterface } from "node:readline/promises";
import bcrypt from "bcryptjs";
import { prisma } from "../src/db";

/** Create or reset an admin from the command line: pnpm create-admin */
const rl = createInterface({ input: process.stdin, output: process.stdout });
const email = (await rl.question("Admin email: ")).trim().toLowerCase();
const name = (await rl.question("Name: ")).trim() || email;
const password = await rl.question("Password (10+ chars): ");
rl.close();
if (password.length < 10) throw new Error("Password too short");
const hash = await bcrypt.hash(password, 12);
await prisma.user.upsert({
  where: { email },
  create: { email, name, role: "admin", passwordHash: hash },
  update: { role: "admin", passwordHash: hash, disabledAt: null },
});
console.log(`Admin ${email} ready.`);
await prisma.$disconnect();
