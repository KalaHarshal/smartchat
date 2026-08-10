const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const nodemailer = require("nodemailer");
const User = require("../Models/User.js");
const Conversation = require("../Models/Conversation.js");
const env = require("../config/env.js");

// Transporter configured for Port 587 + STARTTLS to bypass cloud SMTP blocks
const mailTransporter = nodemailer.createTransport({
  host: "smtp.gmail.com",
  port: 587,
  secure: false, // Must be false for port 587
  auth: {
    user: env.EMAIL,
    pass: env.PASSWORD, // Must be Google 16-character App Password
  },
  tls: {
    rejectUnauthorized: false,
    ciphers: "SSLv3",
  },
  connectionTimeout: 20000, // 20 seconds timeout
  greetingTimeout: 20000,
  socketTimeout: 20000,
});

const register = async (req, res) => {
  let newUser = null;
  let botUser = null;

  try {
    const { name, email, password } = req.body;
    if (!name || !email || !password) {
      return res.status(400).json({
        error: "Please fill all the fields",
      });
    }

    const existingUser = await User.findOne({ email });
    if (existingUser) {
      return res.status(400).json({
        error: "User already exists",
      });
    }

    const imageUrl = `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=random&bold=true`;

    const salt = await bcrypt.genSalt(10);
    const secPass = await bcrypt.hash(password, salt);

    newUser = await User.create({
      name,
      email,
      password: secPass,
      profilePic: imageUrl,
      about: "Hello World!!",
    });

    botUser = await User.create({
      name: "AI Chatbot",
      email: email + "bot",
      password: secPass,
      about: "I am an AI Chatbot to help you",
      profilePic:
        "https://play-lh.googleusercontent.com/Oe0NgYQ63TGGEr7ViA2fGA-yAB7w2zhMofDBR3opTGVvsCFibD8pecWUjHBF_VnVKNdJ",
      isBot: true,
      isEmailVerified: true,
    });

    await Conversation.create({
      members: [newUser._id, botUser._id],
      unreadCounts: [
        { userId: newUser._id, count: 0 },
        { userId: botUser._id, count: 0 },
      ],
    });

    const data = {
      user: {
        id: newUser.id,
      },
    };

    const authtoken = jwt.sign(data, env.JWT_SECRET, { expiresIn: "7d" });
    res.json({ authtoken });
  } catch (error) {
    try {
      if (newUser) await User.findByIdAndDelete(newUser._id);
      if (botUser) await User.findByIdAndDelete(botUser._id);
    } catch (cleanupError) {
      console.error("Cleanup failed:", cleanupError.message);
    }
    console.error("Registration error:", error.message);
    res.status(500).send("Internal Server Error");
  }
};

const login = async (req, res) => {
  try {
    const { email, password, otp } = req.body;

    if (!email || (!password && !otp)) {
      return res.status(400).json({
        error: "Please fill all the fields",
      });
    }

    const user = await User.findOne({ email });

    if (!user) {
      return res.status(400).json({
        error: "Invalid Credentials",
      });
    }

    if (otp) {
      const isValidOtp = await bcrypt.compare(otp.toString(), user.otp.toString());
      if (!isValidOtp) {
        return res.status(400).json({
          error: "Invalid otp",
        });
      }
      if (!user.otpExpiry || user.otpExpiry < new Date()) {
        return res.status(400).json({ error: "OTP expired" });
      }
      user.otp = "";
      await user.save();
    } else {
      const passwordCompare = await bcrypt.compare(password, user.password);
      if (!passwordCompare) {
        return res.status(400).json({
          error: "Invalid Credentials",
        });
      }
    }

    const data = {
      user: {
        id: user.id,
      },
    };

    const authtoken = jwt.sign(data, env.JWT_SECRET, { expiresIn: "7d" });

    res.json({
      authtoken,
      user: {
        _id: user.id,
        name: user.name,
        email: user.email,
        profilePic: user.profilePic,
        isEmailVerified: user.isEmailVerified,
      },
    });
  } catch (error) {
    console.error("Login error:", error.message);
    res.status(500).send("Internal Server Error");
  }
};

const authUser = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select("-password");
    res.json(user);
  } catch (error) {
    console.error("Auth User error:", error.message);
    res.status(500).send("Internal Server Error");
  }
};

const sendotp = async (req, res) => {
  try {
    const { email } = req.body;
    const user = await User.findOne({ email });
    if (!user) {
      return res.status(400).json({ error: "User not found" });
    }
    const otp = Math.floor(100000 + Math.random() * 900000);
    const salt = await bcrypt.genSalt(10);
    const hashedOtp = await bcrypt.hash(otp.toString(), salt);
    user.otp = hashedOtp;
    user.otpExpiry = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes
    await user.save();

    const mailDetails = {
      from: `"SmartChat" <${env.EMAIL}>`,
      to: email,
      subject: `Your SmartChat Login OTP - ${otp}`,
      html: `
        <div style="font-family: Arial, sans-serif; padding: 20px; background-color: #f4f4f4;">
          <div style="max-width: 500px; margin: 0 auto; background: white; padding: 20px; border-radius: 8px;">
            <h2 style="color: #6366f1; text-align: center;">SmartChat Login OTP</h2>
            <p>Your one-time password for logging in is:</p>
            <div style="text-align: center; margin: 20px 0;">
              <span style="font-size: 32px; font-weight: bold; letter-spacing: 5px; color: #6366f1; background: #e0e7ff; padding: 10px 20px; border-radius: 5px;">${otp}</span>
            </div>
            <p style="color: #666; font-size: 12px;">This code is valid for 5 minutes. Do not share it with anyone.</p>
          </div>
        </div>
      `,
    };

    await mailTransporter.sendMail(mailDetails);
    return res.status(200).json({ message: "OTP sent" });
  } catch (error) {
    console.error("Mail error (sendotp):", error);
    res.status(500).json({ error: "Failed to send OTP", details: error.message });
  }
};

const sendVerificationOtp = async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ error: "User not found" });
    if (user.isEmailVerified)
      return res.status(400).json({ error: "Email is already verified" });

    const otp = Math.floor(100000 + Math.random() * 900000);
    const salt = await bcrypt.genSalt(10);
    const hashedOtp = await bcrypt.hash(otp.toString(), salt);
    user.otp = hashedOtp;
    user.otpExpiry = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes
    await user.save();

    const mailDetails = {
      from: `"SmartChat" <${env.EMAIL}>`,
      to: user.email,
      subject: `Verify your SmartChat email – OTP: ${otp}`,
      html: `
        <div style="font-family: Arial, sans-serif; padding: 20px; background-color: #f4f4f4;">
          <div style="max-width: 500px; margin: 0 auto; background: white; padding: 20px; border-radius: 8px;">
            <h2 style="color: #6366f1; text-align: center;">SmartChat Email Verification</h2>
            <p>Hello ${user.name},</p>
            <p>Please use the code below to verify your email address:</p>
            <div style="text-align: center; margin: 20px 0;">
              <span style="font-size: 32px; font-weight: bold; letter-spacing: 5px; color: #6366f1; background: #e0e7ff; padding: 10px 20px; border-radius: 5px;">${otp}</span>
            </div>
            <p style="color: #666; font-size: 12px;">This code is valid for 10 minutes. Do not share it with anyone.</p>
          </div>
        </div>
      `,
    };

    await mailTransporter.sendMail(mailDetails);
    return res.status(200).json({ message: "Verification OTP sent" });
  } catch (error) {
    console.error("Mail error (sendVerificationOtp):", error);
    res.status(500).json({ error: "Failed to send verification OTP", details: error.message });
  }
};

const verifyEmail = async (req, res) => {
  try {
    const { otp } = req.body;
    if (!otp) return res.status(400).json({ error: "OTP is required" });

    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ error: "User not found" });
    if (user.isEmailVerified)
      return res.status(400).json({ error: "Email is already verified" });

    if (!user.otp || !user.otpExpiry)
      return res.status(400).json({ error: "No OTP found. Please request a new one." });

    if (user.otpExpiry < new Date())
      return res.status(400).json({ error: "OTP has expired. Please request a new one." });

    const isValid = await bcrypt.compare(otp.toString(), user.otp);
    if (!isValid) return res.status(400).json({ error: "Invalid OTP" });

    user.isEmailVerified = true;
    user.otp = "";
    user.otpExpiry = null;
    await user.save();

    res.json({ message: "Email verified successfully" });
  } catch (error) {
    console.error("Verify email error:", error.message);
    res.status(500).send("Internal Server Error");
  }
};

module.exports = {
  register,
  login,
  authUser,
  sendotp,
  sendVerificationOtp,
  verifyEmail,
};