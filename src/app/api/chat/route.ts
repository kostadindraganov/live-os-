import { withSession } from "@/server/auth";
import { chatResponse, configuredChat } from "@/server/chat/turn";

export const POST = withSession((request, _context, session) => chatResponse(request, session.token, configuredChat()));
