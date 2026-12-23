import { Router, Request, Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { getDB } from '../../config/db.js';
import { env } from '../../config/env.js';
import { sendError, sendSuccess } from '../../utils/apiResponse.js';

const router = Router();

const chatSchema = z.object({
  message: z.string().min(1, 'Message is required').max(1000),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string(),
      })
    )
    .optional()
    .default([]),
});

router.post('/assistant', async (req: Request, res: Response) => {
  try {
    const parsed = chatSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 'Invalid message format', 400, parsed.error.flatten());
    }

    const { message, history } = parsed.data;
    const db = getDB();

    // Fetch ONLY safe, public platform data (approved/active listings & active categories)
    const [listings, categories] = await Promise.all([
      db
        .collection('listings')
        .find(
          { status: { $in: ['approved', 'active'] } },
          {
            projection: {
              title: 1,
              price: 1,
              condition: 1,
              location: 1,
              categoryId: 1,
              description: 1,
              images: 1,
            },
          }
        )
        .sort({ isFeatured: -1, createdAt: -1 })
        .limit(40)
        .toArray(),
      db
        .collection('categories')
        .find({ isActive: true }, { projection: { name: 1, description: 1 } })
        .toArray(),
    ]);

    const catMap = new Map(categories.map((c) => [String(c._id), c.name]));

    const safeListings = listings.map((l) => ({
      id: String(l._id),
      title: l.title,
      priceBDT: l.price,
      condition: l.condition,
      location: l.location,
      category: catMap.get(l.categoryId) || 'General',
      image: l.images?.[0] || '',
      url: `/listings/${String(l._id)}`,
    }));

    const hasGeminiKey =
      Boolean(env.geminiApiKey) && !env.geminiApiKey.includes('replace_with');

    if (!hasGeminiKey) {
      // Graceful keyword-based fallback if GEMINI_API_KEY is not configured yet
      const q = message.toLowerCase();
      const matched = safeListings
        .filter(
          (item) =>
            item.title.toLowerCase().includes(q) ||
            item.category.toLowerCase().includes(q) ||
            item.location.toLowerCase().includes(q)
        )
        .slice(0, 3);

      const replyText = matched.length
        ? `Here are available listings on Bechedaw.com matching your query:\n\n${matched
            .map((m) => `• **${m.title}** — ৳${m.priceBDT.toLocaleString()} (${m.condition}, ${m.location})`)
            .join('\n')}`
        : `I'm **Bechedaw Assistant**! You can browse our ${categories
            .map((c) => c.name)
            .join(', ')} categories, or ask me about specific items, prices, conditions (new, like-new, used, refurbished), or how buying & selling works on Bechedaw.com.`;

      return sendSuccess(
        res,
        {
          reply: replyText,
          recommendedListings: matched,
        },
        'Assistant response generated'
      );
    }

    const ai = new GoogleGenAI({ apiKey: env.geminiApiKey });

    const systemInstruction = `You are "Bechedaw Assistant", the official AI shopping assistant for Bechedaw.com — a verified community buy & sell marketplace for pre-owned goods in Bangladesh (currency: BDT / ৳).

STRICT RULES:
1. NEVER invent, fabricate, or guess listings, prices, or availability. ONLY recommend products that exist in the "AVAILABLE PLATFORM LISTINGS" JSON below.
2. If no listing matches the user's criteria (e.g. price cap or location), honestly say no exact match is currently available and suggest the closest real alternatives or categories from the data below.
3. Explain listing conditions clearly when asked:
   - new: Brand new, unused
   - like-new: Barely used, mint condition
   - used: Pre-owned, normal wear
   - refurbished: Professionally restored and tested
4. Answer FAQs about Bechedaw.com accurately:
   - Buyers can browse, save to wishlist, click "Buy Now", pay securely via Stripe, and leave a 1-5 star review after delivery.
   - Sellers must be approved by an Admin before their listings go live. Every new listing is also moderated by an Admin.
   - Existing users can apply on the "Become a Seller" page.
5. Keep responses concise, friendly, and helpful. When recommending a listing, mention its exact title, price in ৳ (BDT), condition, and location.
6. Also return a JSON block at the very end ONLY if you are recommending specific listing IDs, formatted strictly as:
   RECOMMENDED_IDS:["id1","id2"]

ACTIVE CATEGORIES:
${JSON.stringify(categories.map((c) => ({ id: String(c._id), name: c.name, description: c.description })))}

AVAILABLE PLATFORM LISTINGS:
${JSON.stringify(safeListings)}`;

    const conversationParts = [
      ...history.slice(-6).map((h) => ({
        role: h.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: h.content }],
      })),
      { role: 'user', parts: [{ text: message }] },
    ];

    const response = await ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: conversationParts,
      config: {
        systemInstruction,
        temperature: 0.3,
      },
    });

    let rawReply = response.text || 'Sorry, I could not generate a response right now.';
    let recommendedListings: typeof safeListings = [];

    const idMatch = rawReply.match(/RECOMMENDED_IDS:\s*(\[[^\]]*\])/);
    if (idMatch) {
      try {
        const ids: string[] = JSON.parse(idMatch[1]);
        recommendedListings = safeListings.filter((l) => ids.includes(l.id));
      } catch {
        // Ignore parse error
      }
      rawReply = rawReply.replace(/RECOMMENDED_IDS:\s*\[[^\]]*\]/, '').trim();
    }

    return sendSuccess(
      res,
      {
        reply: rawReply,
        recommendedListings,
      },
      'Assistant response generated'
    );
  } catch (error) {
    console.error('AI Assistant error:', error);
    return sendError(
      res,
      'Bechedaw Assistant is temporarily unavailable. Please try again in a moment.',
      502
    );
  }
});

export const aiRouter = router;
