import { httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import { httpAction } from "./_generated/server";

const http = httpRouter();

http.route({
  path: "/resend/fund-agreements",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const id = request.headers.get("svix-id");
    const timestamp = request.headers.get("svix-timestamp");
    const signature = request.headers.get("svix-signature");
    if (!id || !timestamp || !signature) return new Response(null, { status: 400 });
    const payload = await request.text();
    if (payload.length > 65_536) return new Response(null, { status: 413 });
    const result = await ctx.runAction(internal.fundAgreementDelivery.receiveWebhook, { id, timestamp, signature, payload });
    return new Response(null, { status: result === "accepted" ? 200 : result === "retry" ? 503 : 400 });
  }),
});

export default http;
