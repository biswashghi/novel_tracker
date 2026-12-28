import { API_CONTRACTS } from "../src/lib/api-version.js";
import { uploadHooks } from "./request-metrics.js";
import { MAX_MUTATIONS_PER_BATCH, pushMutations } from "./sync-push.js";

export function registerUpload(app, database) {
  app.decorateRequest("upload", null);
  app.post(API_CONTRACTS.v1.endpoints.pushMutations.path, uploadHooks, async (request, reply) => {
    const mutations = Array.isArray(request.body?.mutations) ? request.body.mutations : null;
    if (!mutations) return reply.code(400).send({ error: "mutations must be an array" });
    if (mutations.length > MAX_MUTATIONS_PER_BATCH) return reply.code(413).send({ error: "mutation batch is too large" });
    const profile = request.upload;
    profile.values.batchSize = mutations.length;
    profile.mark("preHandlerMs");
    const client = await database.connect();
    try {
      profile.mark("poolMs");
      await client.query("BEGIN");
      profile.mark("beginMs");
      const response = await pushMutations(client, request.userSubject, mutations, profile);
      await client.query("COMMIT");
      profile.mark("commitMs");
      return response;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });
}
