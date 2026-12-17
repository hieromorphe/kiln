import { createFileRoute } from "@tanstack/react-router";
import { Studio } from "@/composer/Studio";

export const Route = createFileRoute("/")({ component: Studio });
