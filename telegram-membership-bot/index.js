import { Telegraf, Markup, Input} from "telegraf";
import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import crypto from "crypto";

dotenv.config();

const bot = new Telegraf(process.env.BOT_TOKEN);

const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY
);

const PRICE = 90;

// Welcome message
bot.start(async (ctx) => {
    const user = ctx.from;

    const { data: member, error } = await supabase
        .from("members")
        .select("is_active")
        .eq("telegram_user_id", String(user.id))
        .maybeSingle();

    if (error) {
        console.error(error);
        return ctx.reply("Something went wrong. Please try again.");
    }

    if (member?.is_active) {
        return ctx.reply(
            "🎉 You already have lifetime membership!"
        );
    }

    return ctx.replyWithPhoto(
        Input.fromLocalFile("./assets/welcome.jpeg"),
        {
            caption: `Welcome ${user.first_name}! 👋\n\n` +
            "Join our exclusive private community.\n\n" +
            "⭐ Lifetime Membership: 90 Stars\n\n" +
            "Pay once and enjoy lifetime access.",
            ...Markup.inlineKeyboard([
                Markup.button.callback(
                "⭐ Join Now – 90 Stars",
                "buy_lifetime"
            )
        ])
    }
    );
});

// Generate payment invoice
bot.action("buy_lifetime", async (ctx) => {
    await ctx.answerCbQuery();

    const user = ctx.from;

    // Check existing membership
    const { data: member, error } = await supabase
        .from("members")
        .select("is_active")
        .eq("telegram_user_id", String(user.id))
        .maybeSingle();

    if (error) {
        console.error(error);
        return ctx.reply("Unable to check membership. Try again.");
    }

    if (member?.is_active) {
        return ctx.reply("You already have lifetime access! 🎉");
    }

    // Generate a unique invoice payload
    const payload = `lifetime_${user.id}_${crypto.randomUUID()}`;

    // Save pending invoice
    const { error: invoiceError } = await supabase
        .from("pending_invoices")
        .insert({
            invoice_payload: payload,
            telegram_user_id: String(user.id),
            amount: PRICE,
            status: "pending"
        });

    if (invoiceError) {
        console.error(invoiceError);
        return ctx.reply("Could not create your invoice. Try again.");
    }

    // Send Telegram Stars invoice
    try {
        await ctx.replyWithInvoice({
            title: "Lifetime Membership",
            description: "One-time payment for lifetime access to our private community.",
            payload: payload,
            provider_token: "",
            currency: "XTR",
            prices: [
                {
                    label: "Lifetime Membership",
                    amount: PRICE
                }
            ]
        });
    } catch (error) {
        console.error("Invoice error:", error);
        await ctx.reply("Unable to generate payment. Please try again.");
    }
});

// Verify payment before Telegram processes it
bot.on("pre_checkout_query", async (ctx) => {
    const query = ctx.preCheckoutQuery;

    try {
        const { data: invoice, error } = await supabase
            .from("pending_invoices")
            .select("*")
            .eq("invoice_payload", query.invoice_payload)
            .eq("telegram_user_id", String(query.from.id))
            .eq("status", "pending")
            .maybeSingle();

        if (
            error ||
            !invoice ||
            query.currency !== "XTR" ||
            query.total_amount !== PRICE ||
            invoice.amount !== PRICE
        ) {
            return ctx.answerPreCheckoutQuery(
                false,
                "Invalid or expired payment. Please request a new invoice."
            );
        }

        await ctx.answerPreCheckoutQuery(true);

    } catch (error) {
        console.error("Pre-checkout error:", error);

        await ctx.answerPreCheckoutQuery(
            false,
            "Payment verification failed. Please try again."
        );
    }
});

// Receive successful payments
bot.on("message", async (ctx, next) => {
    const payment = ctx.message.successful_payment;

    if (!payment) return next();

    const user = ctx.from;

    // Verify payment details
    if (
        payment.currency !== "XTR" ||
        payment.total_amount !== 90
    ) {
        console.error("Unexpected payment details", payment);
        return;
    }

    // Process payment atomically in Supabase
    const { data: success, error } = await supabase.rpc(
        "complete_membership_payment",
        {
            p_user_id: String(user.id),
            p_username: user.username || null,
            p_first_name: user.first_name,
            p_payload: payment.invoice_payload,
            p_charge_id: payment.telegram_payment_charge_id,
            p_amount: payment.total_amount,
            p_currency: payment.currency
        }
    );

    if (error || !success) {
        console.error("Payment processing failed:", error);

        return ctx.reply(
            "Your payment was received, but membership activation needs assistance. Please contact support."
        );
    }

    try {
        // Generate a unique invitation link
        const invite = await ctx.telegram.createChatInviteLink(
            process.env.GROUP_CHAT_ID,
            {
                member_limit: 1,
                expire_date: Math.floor(Date.now() / 1000) + 86400
            }
        );

        await ctx.reply(
            "🎉 PAYMENT SUCCESSFUL!\n\n" +
            "Your lifetime membership is active.\n\n" +
            "Click below to enter our private community.\n\n" +
            "Your invitation link expires in 24 hours and can only be used once.\n\n" +
            invite.invite_link,
            {
                disable_web_page_preview: true
            }
        );

        console.log(
            `Membership activated for Telegram user ${user.id}`
        );

    } catch (error) {
        console.error("Invitation error:", error);

        await ctx.reply(
            "Your payment and membership have been confirmed, " +
            "but we couldn't generate your invitation link.\n\n" +
            "Please contact support to receive your group access."
        );
    }
});

bot.command("groupid", async (ctx) => {
    if (ctx.chat.type === "private") {
        return ctx.reply("Run this command inside your private group.");
    }

    await ctx.reply(
        `Your group ID is: ${ctx.chat.id}`
    );
});

bot.command("checkgroup", async (ctx) => {
    try {
        const group = await ctx.telegram.getChat(
            process.env.GROUP_CHAT_ID
        );

        await ctx.reply(
            "✅ Group connection successful!\n\n" +
            `Group name: ${group.title}\n` +
            `Group ID: ${group.id}\n` +
            `Group type: ${group.type}`
        );

    } catch (error) {
        console.error("Group connection error:", error);

        await ctx.reply(
            "❌ Could not connect to the group. Check the group ID and bot permissions."
        );
    }
});

bot.launch();

console.log("Membership bot is running!");