const OpenAI = require("openai");
const Message = require("../Models/Message.js");
const Conversation = require("../Models/Conversation.js");
const User = require("../Models/User.js");
const { OPENAI_MODEL, OPENAI_API_KEY } = require("../secrets.js");

const ai = new OpenAI({ apiKey: OPENAI_API_KEY });

/**
 * Helper: Verifies if a conversation exists and if the user is a member.
 */
const verifyConversationMembership = async (conversationId, userId) => {
  const conversation = await Conversation.findById(conversationId);
  if (!conversation) {
    return { error: "Conversation not found", status: 404 };
  }
  const isMember = conversation.members.some(
    (m) => m.toString() === userId.toString()
  );
  if (!isMember) {
    return { error: "Forbidden", status: 403 };
  }
  return { conversation, error: null };
};

const allMessage = async (req, res) => {
  try {
    const { error, status } = await verifyConversationMembership(req.params.id, req.user.id);
    if (error) return res.status(status).json({ error });

    // Mark all unseen messages as seen in a single bulk write
    await Message.updateMany(
      {
        conversationId: req.params.id,
        hiddenFrom: { $ne: req.user.id },
        "seenBy.user": { $ne: req.user.id },
      },
      { $addToSet: { seenBy: { user: req.user.id, seenAt: new Date() } } }
    );

    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.max(1, parseInt(req.query.limit) || 50);
    const skip = (page - 1) * limit;

    const messagesRaw = await Message.find({
      conversationId: req.params.id,
      hiddenFrom: { $ne: req.user.id },
    })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("replyTo", "text imageUrl senderId softDeleted")
      .lean();

    const messages = messagesRaw.reverse();

    // Sanitize soft-deleted messages before sending to client
    const sanitized = messages.map((msg) => {
      if (!msg.softDeleted) return msg;
      return {
        ...msg,
        text: "This message was deleted",
        imageUrl: undefined,
      };
    });

    const hasMore = messagesRaw.length === limit;
    res.json({ messages: sanitized, hasMore, page });
  } catch (error) {
    console.error("allMessage Error:", error.message);
    res.status(500).json({ error: "Internal Server Error" });
  }
};

const deleteMessage = async (req, res) => {
  const { scope } = req.body;
  if (!scope || !["me", "everyone"].includes(scope)) {
    return res.status(400).json({ error: 'scope must be "me" or "everyone"' });
  }

  try {
    const message = await Message.findById(req.params.id);
    if (!message) return res.status(404).json({ error: "Message not found" });

    if (scope === "everyone") {
      if (message.senderId.toString() !== req.user.id) {
        return res.status(403).json({ error: "Only the sender can delete for everyone" });
      }
      message.softDeleted = true;
      await message.save();
    } else {
      // Atomic update for "me"
      await Message.updateOne(
        { _id: req.params.id },
        { $addToSet: { hiddenFrom: req.user.id } }
      );
    }

    // Return updated message
    const updatedMessage = await Message.findById(req.params.id).lean();
    res.status(200).json(updatedMessage);
  } catch (error) {
    console.error("deleteMessage Error:", error.message);
    res.status(500).json({ error: "Internal Server Error" });
  }
};

const clearChat = async (req, res) => {
  try {
    const { error, status } = await verifyConversationMembership(req.params.conversationId, req.user.id);
    if (error) return res.status(status).json({ error });

    await Message.updateMany(
      {
        conversationId: req.params.conversationId,
        hiddenFrom: { $ne: req.user.id },
      },
      { $addToSet: { hiddenFrom: req.user.id } }
    );

    res.status(200).json({ message: "Chat cleared" });
  } catch (error) {
    console.error("clearChat Error:", error.message);
    res.status(500).json({ error: "Internal Server Error" });
  }
};

const streamAiResponse = async function* (text, senderId, conversationId) {
  const conv = await Conversation.findById(conversationId);
  const botMember = await User.findOne({
    _id: { $in: conv.members },
    isBot: true,
  });

  if (!botMember) {
    yield { type: "error" };
    return;
  }
  const botId = botMember._id;

  // Save user message first so it gets a real _id
  const userMessage = await Message.create({
    conversationId,
    senderId,
    text,
    seenBy: [{ user: botId, seenAt: new Date() }],
  });
  yield { type: "user-message", message: userMessage };

  // Build chat history (skip the message we just saved and image-only messages)
  const messagelist = await Message.find({
    conversationId,
    _id: { $ne: userMessage._id },
    text: { $exists: true, $ne: null },
  })
    .sort({ createdAt: -1 })
    .limit(19)
    .lean();

  const history = messagelist.reverse().map((m) => ({
    role: m.senderId.toString() === senderId.toString() ? "user" : "assistant",
    content: m.text,
  }));

  const systemMessage = botMember.about ? [{ role: "system", content: botMember.about }] : [];

  let fullText = "";
  try {
    const stream = await ai.chat.completions.create({
      model: OPENAI_MODEL,
      messages: [...systemMessage, ...history, { role: "user", content: text }],
      temperature: 0.5,
      max_tokens: 1024,
      stream: true,
    });

    for await (const chunk of stream) {
      const chunkText = chunk.choices?.[0]?.delta?.content || "";
      if (chunkText) {
        fullText += chunkText;
        yield { type: "chunk", text: chunkText };
      }
    }
  } catch (err) {
    console.error("OpenAI stream error:", err.message);
    // Roll back the user message so the conversation stays consistent
    await Message.findByIdAndDelete(userMessage._id);
    yield { type: "error", userMessageId: userMessage._id.toString() };
    return;
  }

  if (!fullText) {
    await Message.findByIdAndDelete(userMessage._id);
    yield { type: "error", userMessageId: userMessage._id.toString() };
    return;
  }

  const botMessage = await Message.create({
    conversationId,
    senderId: botId,
    text: fullText,
  });

  await Conversation.updateOne(
    { _id: conversationId },
    { latestmessage: fullText }
  );

  yield { type: "done", message: botMessage };
};

const sendMessageHandler = async (data) => {
  const {
    text,
    imageUrl,
    senderId,
    conversationId,
    receiverId,
    isReceiverInsideChatRoom,
    replyTo,
  } = data;

  const seenBy = isReceiverInsideChatRoom
    ? [{ user: receiverId, seenAt: new Date() }]
    : [];

  const message = await Message.create({
    conversationId,
    senderId,
    text,
    imageUrl,
    seenBy,
    ...(replyTo && { replyTo }),
  });

  // Update conversation: latest message and unread count via atomic $inc
  const updateQuery = { latestmessage: text || "sent an image" };
  
  if (!isReceiverInsideChatRoom) {
    await Conversation.updateOne(
      { _id: conversationId, "unreadCounts.userId": receiverId },
      { 
        $set: { latestmessage: text || "sent an image" },
        $inc: { "unreadCounts.$.count": 1 } 
      }
    );
  } else {
    await Conversation.updateOne({ _id: conversationId }, { $set: updateQuery });
  }

  await message.populate("replyTo", "text imageUrl senderId softDeleted");
  return message;
};

const deleteMessageHandler = async ({ messageId, scope, requesterId }) => {
  try {
    const message = await Message.findById(messageId);
    if (!message) return false;

    if (scope === "everyone") {
      if (message.senderId.toString() !== requesterId.toString()) return false;
      message.softDeleted = true;
      await message.save();
    } else {
      // Atomic hide
      await Message.updateOne(
        { _id: messageId },
        { $addToSet: { hiddenFrom: requesterId } }
      );
    }

    return await Message.findById(messageId).lean();
  } catch (error) {
    console.error("deleteMessageHandler Error:", error.message);
    return false;
  }
};

const bulkHide = async (req, res) => {
  const { messageIds } = req.body;
  if (!Array.isArray(messageIds) || messageIds.length === 0) {
    return res.status(400).json({ error: "messageIds must be a non-empty array" });
  }
  
  try {
    await Message.updateMany(
      { _id: { $in: messageIds }, hiddenFrom: { $ne: req.user.id } },
      { $addToSet: { hiddenFrom: req.user.id } }
    );
    res.status(200).json({ message: "Messages hidden" });
  } catch (error) {
    console.error("bulkHide Error:", error.message);
    res.status(500).json({ error: "Internal Server Error" });
  }
};

const toggleStar = async (req, res) => {
  try {
    const message = await Message.findById(req.params.id);
    if (!message) return res.status(404).json({ error: "Message not found" });

    const { error, status } = await verifyConversationMembership(message.conversationId, req.user.id);
    if (error) return res.status(status).json({ error });

    const isStarred = message.starredBy.some((id) => id.toString() === req.user.id);
    
    // Use atomic updates to prevent race conditions
    const updateOp = isStarred 
      ? { $pull: { starredBy: req.user.id } }
      : { $addToSet: { starredBy: req.user.id } };

    const updatedMessage = await Message.findByIdAndUpdate(
      req.params.id,
      updateOp,
      { new: true }
    ).lean();

    res.status(200).json({ 
      isStarred: !isStarred, 
      starredBy: updatedMessage.starredBy 
    });
  } catch (error) {
    console.error("toggleStar Error:", error.message);
    res.status(500).json({ error: "Internal Server Error" });
  }
};

const getStarredMessages = async (req, res) => {
  try {
    const messages = await Message.find({
      starredBy: req.user.id,
      hiddenFrom: { $ne: req.user.id },
      softDeleted: { $ne: true },
    })
      .sort({ createdAt: -1 })
      .populate({
        path: "conversationId",
        select: "members",
        populate: {
          path: "members",
          select: "-password",
        },
      })
      .lean();

    res.json(messages);
  } catch (error) {
    console.error("getStarredMessages Error:", error.message);
    res.status(500).json({ error: "Internal Server Error" });
  }
};

module.exports = {
  allMessage,
  streamAiResponse,
  deleteMessage,
  bulkHide,
  clearChat,
  sendMessageHandler,
  deleteMessageHandler,
  toggleStar,
  getStarredMessages,
};