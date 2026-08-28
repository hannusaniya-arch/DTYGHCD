import { Router, raw } from 'express';
import { verifyZenoWebhook, handleZenoWebhookEvent, WebhookSignatureError } from '../../services/zenobank/webhookHandler';
import { logger } from '../../utils/logger';

export const zenoWebhookRouter = Router();

// IMPORTANT: this route must receive the RAW request body — Zeno's
// signature is computed over the exact bytes sent, and re-serializing a
// JSON-parsed body will break verification. This router is mounted BEFORE
// express.json() in src/api/index.ts for that reason; see the comment
// there if you're wondering why body parsing looks different here.
zenoWebhookRouter.post('/zenobank', raw({ type: 'application/json' }), async (req, res) => {
  const svixId = req.header('svix-id');
  const svixTimestamp = req.header('svix-timestamp');
  const svixSignature = req.header('svix-signature');

  if (!svixId || !svixTimestamp || !svixSignature) {
    return res.status(400).json({ error: 'Missing svix signature headers' });
  }

  try {
    const event = verifyZenoWebhook(req.body, {
      'svix-id': svixId,
      'svix-timestamp': svixTimestamp,
      'svix-signature': svixSignature,
    });

    await handleZenoWebhookEvent(svixId, event);

    // Any 2xx acknowledges the delivery. Zeno retries on non-2xx per its
    // schedule (5s, 5m, 30m, 2h, 5h, 10h), so real processing failures
    // should still return a non-2xx to get retried rather than silently
    // swallowed.
    return res.status(200).json({ received: true });
  } catch (err) {
    if (err instanceof WebhookSignatureError) {
      logger.warn({ svixId }, 'rejected zeno webhook — bad signature');
      return res.status(400).json({ error: 'Invalid signature' });
    }
    logger.error({ svixId, err }, 'zeno webhook processing failed');
    return res.status(500).json({ error: 'Processing failed' });
  }
});
