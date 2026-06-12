import type { Metadata } from "next";
import "./globals.css";
import Header from "@/components/Header";
import ClientRoot from "@/components/ClientRoot";

export const metadata: Metadata = {
  title: "ControlTower — govern your agent fleet",
  description:
    "Mission control and governance for fleets of AI agents: live DAG, policy gates, human approvals, hash-chained audit.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">
        <Header />
        <main className="mx-auto max-w-7xl px-4 py-6">{children}</main>
        <ClientRoot />
      </body>
    </html>
  );
}
