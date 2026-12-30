import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { getDb, runInTransaction, nowIso } from './database.js';
import { deterministicUuid, hashPassword } from '../utils/crypto.js';
import { ROLES, SPEAKER_CATEGORIES, SPEAKER_STATUS, VERIFICATION_STATUS, BOOKING_STATUS, ALLOCATION_STATUS, PAYMENT_STATUS, TRANSACTION_STATUS, INVOICE_STATUS, NOTIFICATION_TYPE } from '../utils/constants.js';
import { PERMISSION_DEFINITIONS } from '../utils/permissions.js';
import { ensureDefaultEmailTemplates } from '../utils/email-service.js';

function futureDate(daysAhead) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysAhead);
  return d.toISOString().slice(0, 10);
}

function pastIso(minutesAgo) {
  return new Date(Date.now() - minutesAgo * 60 * 1000).toISOString();
}

export function seedDatabase({ force = false } = {}) {
  const db = getDb();
  const existing = db.prepare('SELECT COUNT(*) AS count FROM profiles').get();
  if (existing.count > 0 && !force) {
    return { seeded: false, reason: 'already_seeded' };
  }

  return runInTransaction(() => {
    const now = nowIso();

    // 1. Seed categories (idempotent)
    const categoryIdByCode = {};
    const upsertCategory = db.prepare(`
      INSERT INTO speaker_categories (id, code, name, slug, description, icon, sort_order, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(code) DO UPDATE SET name = excluded.name, description = excluded.description
    `);
    SPEAKER_CATEGORIES.forEach((cat, idx) => {
      const existingCat = db.prepare('SELECT id FROM speaker_categories WHERE code = ?').get(cat.code);
      const id = existingCat ? existingCat.id : deterministicUuid(`cat:${cat.code}`);
      upsertCategory.run(id, cat.code, cat.name, cat.slug, cat.description, cat.icon, idx + 1);
      categoryIdByCode[cat.code] = id;
    });

    if (existing.count > 0 && !force) {
      return { seeded: false };
    }

    // 2. Seed core accounts (deterministic UUIDs so JWT sub stays valid across serverless cold starts)
    const adminId = deterministicUuid('profile:admin@speakerbooker.com');
    const customerId = deterministicUuid('profile:customer@techcorp.com');
    const speakerUserId = deterministicUuid('profile:ananya@speakerbooker.com');

    const insertProfile = db.prepare(`
      INSERT OR IGNORE INTO profiles (
        id, email, password_hash, full_name, phone, company_name, job_title, organization,
        bio, headline, is_email_verified, user_status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'ACTIVE', ?, ?)
    `);

    insertProfile.run(
      adminId,
      'admin@speakerbooker.com',
      hashPassword('Admin@123'),
      'Shruti Srivastava',
      '+91 98200 10001',
      'Speaker Booker',
      'Founder & Admin',
      'Speaker Booker Bureau',
      'Sole curator and final decision-maker across every engagement.',
      'Platform Owner & Chief Curator',
      now,
      now
    );

    insertProfile.run(
      customerId,
      'customer@techcorp.com',
      hashPassword('Customer@123'),
      'Sarah Johnson',
      '+91 98200 20002',
      'TechCorp India',
      'VP of Events & Brand',
      'TechCorp India Pvt. Ltd.',
      'Curating flagship developer conferences and executive offsites.',
      'Events Leader at TechCorp',
      now,
      now
    );

    insertProfile.run(
      speakerUserId,
      'ananya@speakerbooker.com',
      hashPassword('Speaker@123'),
      'Dr. Ananya Rao',
      '+91 98200 30003',
      'Helios AI Labs',
      'Principal AI Scientist',
      'Helios AI Labs',
      'Applied AI researcher building safe, human-centered systems for scale.',
      'Principal AI Scientist & TEDx Speaker',
      now,
      now
    );

    const resolvedAdminId = db.prepare('SELECT id FROM profiles WHERE email = ?').get('admin@speakerbooker.com').id;
    const resolvedCustomerId = db.prepare('SELECT id FROM profiles WHERE email = ?').get('customer@techcorp.com').id;
    const resolvedSpeakerUserId = db.prepare('SELECT id FROM profiles WHERE email = ?').get('ananya@speakerbooker.com').id;

    const insertRole = db.prepare(`
      INSERT OR IGNORE INTO user_roles (id, profile_id, role, is_active, assigned_by_id, assigned_at)
      VALUES (?, ?, ?, 1, ?, ?)
    `);
    insertRole.run(deterministicUuid('role:admin@speakerbooker.com:SUPER_ADMIN'), resolvedAdminId, ROLES.SUPER_ADMIN, resolvedAdminId, now);
    insertRole.run(deterministicUuid('role:customer@techcorp.com:CUSTOMER'), resolvedCustomerId, ROLES.CUSTOMER, resolvedAdminId, now);
    insertRole.run(deterministicUuid('role:ananya@speakerbooker.com:SPEAKER'), resolvedSpeakerUserId, ROLES.SPEAKER, resolvedAdminId, now);

    // 3. Seed 6 curated, verified speakers
    const speakerSeed = [
      {
        slug: 'dr-ananya-rao',
        profileId: resolvedSpeakerUserId,
        displayName: 'Dr. Ananya Rao',
        headline: 'Principal AI Scientist & Responsible Systems Architect',
        shortBio: 'Leads applied AI safety and multi-agent systems research, advising Fortune 500 boards and global summits on practical AI transformation.',
        longBio: 'Dr. Ananya Rao has spent 14 years translating frontier machine learning research into resilient real-world deployments across healthcare, fintech, and enterprise software. Her TEDx talk on human-in-the-loop intelligence has reached over 1.2M viewers. She delivers crisp, jargon-free keynotes tailored to both engineering teams and boardrooms.',
        categories: ['TECHNOLOGY_AND_AI', 'BUSINESS_LEADERSHIP'],
        expertise: [
          { topic: 'Applied AI Strategy', years: 12, proficiency: 'expert' },
          { topic: 'AI Safety & Governance', years: 8, proficiency: 'expert' },
          { topic: 'Multi-Agent Systems', years: 6, proficiency: 'expert' },
        ],
        languages: ['English', 'Hindi', 'Kannada'],
        feeMin: 180000,
        feeMax: 320000,
        city: 'Bengaluru',
        state: 'Karnataka',
        travelRequired: 1,
        rating: 4.95,
        ratingCount: 38,
        bookingCount: 27,
        topics: ['AI Beyond the Hype', 'Designing Trustworthy AI Teams', 'Executive Playbook for Agentic Workflows'],
        achievements: [
          { title: 'TEDx Bengaluru Featured Speaker', issuer: 'TEDx', date: '2025-03-14' },
          { title: 'Top 25 Women in AI Asia', issuer: 'AsiaTech Council', date: '2024-11-02' },
          { title: 'Author: Practical Intelligence', issuer: 'Penguin Business', date: '2024-06-18' },
        ],
        media: [
          { kind: 'video', title: 'Keynote: Building Systems Humans Trust (2025)', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', durationSec: 1140 },
          { kind: 'slides', title: 'Executive AI Governance Framework Deck', url: 'https://example.com/decks/ananya-ai-governance', durationSec: null },
        ],
      },
      {
        slug: 'rohan-kapoor',
        profileId: null,
        displayName: 'Rohan Kapoor',
        headline: 'Ex-CEO & Scaling Strategy Advisor',
        shortBio: 'Built and exited two B2B SaaS ventures across India and North America; mentors founders on capital discipline and high-trust culture.',
        longBio: 'Over two decades as a founder, operator, and board chair, Rohan Kapoor has navigated hyper-growth, market downturns, and global expansion. His sessions blend candid war stories with actionable frameworks for leadership alignment, pricing power, and executive decision-making.',
        categories: ['BUSINESS_LEADERSHIP', 'LEADERSHIP_AND_MANAGEMENT'],
        expertise: [
          { topic: 'Founder-to-CEO Transition', years: 15, proficiency: 'expert' },
          { topic: 'Enterprise Go-To-Market', years: 14, proficiency: 'expert' },
          { topic: 'High-Trust Cultures', years: 11, proficiency: 'expert' },
        ],
        languages: ['English', 'Hindi'],
        feeMin: 220000,
        feeMax: 400000,
        city: 'Mumbai',
        state: 'Maharashtra',
        travelRequired: 1,
        rating: 4.9,
        ratingCount: 29,
        bookingCount: 22,
        topics: ['Scaling Without Losing the Soul', 'Decision Velocity in Uncertain Markets', 'The Founder Operating System'],
        achievements: [
          { title: 'EY Entrepreneur of the Year Finalist', issuer: 'EY India', date: '2023-09-20' },
          { title: 'Built $120M ARR SaaS Platform', issuer: 'CloudScale Global', date: '2022-04-10' },
        ],
        media: [
          { kind: 'video', title: 'Summit Opening: Operating at 10x Clarity', url: 'https://example.com/videos/rohan-opening', durationSec: 1620 },
        ],
      },
      {
        slug: 'dr-meera-nair',
        profileId: null,
        displayName: 'Dr. Meera Nair',
        headline: 'Neuroscientist & Workplace Burnout Researcher',
        shortBio: 'Translates cognitive neuroscience into practical rituals for sustained focus, emotional resilience, and sustainable executive performance.',
        longBio: 'Dr. Meera Nair directs an applied behavioral neuroscience lab studying attention fragmentation, recovery cycles, and decision fatigue in high-pressure organizations. Her interactive workshops consistently rank #1 at leadership offsites and global wellness summits.',
        categories: ['SCIENCE_AND_MEDICINE', 'HEALTH_AND_WELLNESS'],
        expertise: [
          { topic: 'Cognitive Performance', years: 13, proficiency: 'expert' },
          { topic: 'Burnout Prevention', years: 9, proficiency: 'expert' },
          { topic: 'Sleep & Recovery Science', years: 10, proficiency: 'expert' },
        ],
        languages: ['English', 'Malayalam'],
        feeMin: 140000,
        feeMax: 240000,
        city: 'Hyderabad',
        state: 'Telangana',
        travelRequired: 1,
        rating: 4.92,
        ratingCount: 44,
        bookingCount: 31,
        topics: ['Reclaiming Deep Focus', 'The Neuroscience of Calm Leadership', 'Designing Sustainable Teams'],
        achievements: [
          { title: 'Published in Nature Human Behaviour', issuer: 'Nature Portfolio', date: '2024-02-11' },
          { title: 'National Wellness Educator Award', issuer: 'Indian Health Forum', date: '2025-01-19' },
        ],
        media: [
          { kind: 'video', title: 'Why Your Best Ideas Happen Off-Screen', url: 'https://example.com/videos/meera-focus', durationSec: 980 },
        ],
      },
      {
        slug: 'kabir-sengupta',
        profileId: null,
        displayName: 'Kabir Sengupta',
        headline: 'Climate Strategist & Policy Architect',
        shortBio: 'Advises ministries and industrial conglomerates on decarbonization roadmaps, green finance, and circular supply chains.',
        longBio: 'Kabir Sengupta bridges public policy, infrastructure economics, and corporate sustainability. Having helped structure over $800M in green transition financing across South Asia, he brings pragmatic clarity to climate commitments that drive measurable commercial returns.',
        categories: ['POLICY_AND_GOVERNANCE', 'SOCIAL_CORPORATE_RESPONSIBILITY'],
        expertise: [
          { topic: 'Net-Zero Roadmaps', years: 12, proficiency: 'expert' },
          { topic: 'Green Finance', years: 9, proficiency: 'expert' },
          { topic: 'Public-Private Policy', years: 14, proficiency: 'expert' },
        ],
        languages: ['English', 'Hindi', 'Bengali'],
        feeMin: 150000,
        feeMax: 280000,
        city: 'New Delhi',
        state: 'Delhi',
        travelRequired: 1,
        rating: 4.86,
        ratingCount: 19,
        bookingCount: 16,
        topics: ['The Economics of Transition', 'Policy Meets Innovation', 'Building Climate-Resilient Supply Chains'],
        achievements: [
          { title: 'Advisor, National Energy Transition Council', issuer: 'Policy India', date: '2025-05-01' },
          { title: 'WEF Young Global Leader Honoree', issuer: 'World Economic Forum', date: '2023-03-14' },
        ],
        media: [
          { kind: 'video', title: 'Keynote: Decarbonizing Profitably', url: 'https://example.com/videos/kabir-climate', durationSec: 1320 },
        ],
      },
      {
        slug: 'tara-deshmukh',
        profileId: null,
        displayName: 'Tara Deshmukh',
        headline: 'Creative Director & Brand Storyteller',
        shortBio: 'Former design lead for iconic global launches, teaching teams how narrative craft and design clarity turn products into movements.',
        longBio: 'Tara Deshmukh crafts visual identities, product narratives, and keynote stages for technology pioneers and cultural institutions. Known for electric, visually rich presentations, she helps cross-functional teams rethink storytelling from first principles.',
        categories: ['CREATIVE_AND_ART', 'MOTIVATION_AND_INSPIRATION'],
        expertise: [
          { topic: 'Narrative Design', years: 11, proficiency: 'expert' },
          { topic: 'Brand Architecture', years: 13, proficiency: 'expert' },
          { topic: 'Stage Storytelling', years: 9, proficiency: 'expert' },
        ],
        languages: ['English', 'Marathi', 'Hindi'],
        feeMin: 120000,
        feeMax: 220000,
        city: 'Pune',
        state: 'Maharashtra',
        travelRequired: 1,
        rating: 4.88,
        ratingCount: 25,
        bookingCount: 19,
        topics: ['Story Is the Strategy', 'Design Thinking for Skeptics', 'Crafting Unforgettable Launches'],
        achievements: [
          { title: 'Red Dot Design Jury Member', issuer: 'Red Dot', date: '2024-10-08' },
          { title: 'Cannes Lions Shortlist Speaker', issuer: 'Cannes Lions', date: '2023-06-21' },
        ],
        media: [
          { kind: 'video', title: 'How Stories Outlast Features', url: 'https://example.com/videos/tara-story', durationSec: 1050 },
        ],
      },
      {
        slug: 'vikram-chatterjee',
        profileId: null,
        displayName: 'Prof. Vikram Chatterjee',
        headline: 'Education Futurist & Learning Systems Designer',
        shortBio: 'Reimagines university and corporate learning in an era of AI tutors, project-based mastery, and lifelong reskilling.',
        longBio: 'Professor Vikram Chatterjee partners with universities, ed-tech founders, and enterprise L&D chiefs to build adaptive learning ecosystems that measurably improve retention and career mobility. His talks combine empirical research with memorable classroom stories.',
        categories: ['EDUCATION_AND_LEARNING', 'TECHNOLOGY_AND_AI'],
        expertise: [
          { topic: 'AI-Native Education', years: 7, proficiency: 'expert' },
          { topic: 'Curriculum Design', years: 16, proficiency: 'expert' },
          { topic: 'Workforce Reskilling', years: 10, proficiency: 'expert' },
        ],
        languages: ['English', 'Bengali'],
        feeMin: 95000,
        feeMax: 180000,
        city: 'Kolkata',
        state: 'West Bengal',
        travelRequired: 1,
        rating: 4.84,
        ratingCount: 21,
        bookingCount: 14,
        topics: ['Teaching in the Age of Instant Answers', 'From Degrees to Capabilities', 'Building Learning Organizations'],
        achievements: [
          { title: 'Distinguished Educator Medal', issuer: 'All-India Academic Guild', date: '2024-08-15' },
        ],
        media: [
          { kind: 'video', title: 'Future of Mastery Learning', url: 'https://example.com/videos/vikram-learning', durationSec: 1200 },
        ],
      },
    ];

    const speakerIds = [];
    const insertSpeaker = db.prepare(`
      INSERT INTO speakers (
        id, slug, profile_id, display_name, headline, short_bio, long_bio,
        categories_json, expertise_areas_json, languages_json,
        verification_status, verified_at, verification_note,
        presentation_topics_json, fee_range_min, fee_range_max, currency,
        photo_url, city, state, country, travel_required, speaker_status, is_public,
        rating_average, rating_count, booking_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, 'India', ?, ?, 1, ?, ?, ?, ?, ?)
    `);

    const insertSpeakerCat = db.prepare(`
      INSERT OR IGNORE INTO speaker_category_relations (id, speaker_id, category_id, is_primary)
      VALUES (?, ?, ?, ?)
    `);
    const insertExpertise = db.prepare(`
      INSERT OR IGNORE INTO speaker_expertise (id, speaker_id, topic, years_of_experience, proficiency, sort_order)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const insertAchievement = db.prepare(`
      INSERT INTO speaker_achievements (id, speaker_id, title, issuer, date, is_verified)
      VALUES (?, ?, ?, ?, ?, 1)
    `);
    const insertMedia = db.prepare(`
      INSERT INTO speaker_media (id, speaker_id, kind, url, title, duration_sec, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insertAvailability = db.prepare(`
      INSERT INTO speaker_availability (id, speaker_id, date, start_time, end_time, timezone, is_available, note)
      VALUES (?, ?, ?, ?, ?, 'Asia/Kolkata', 1, ?)
    `);

    // 5 new speakers with distinct area specialities (added after existing seed)
    const newSpeakerSeed = [
      {
        slug: 'dr-aisha-patel',
        displayName: 'Dr. Aisha Patel',
        headline: 'Classical Musician & Composer',
        shortBio: 'Renowned sitar virtuoso and composer who blends traditional Indian classical music with contemporary global sounds.',
        longBio: 'Dr. Aisha Patel is a seventh-generation sitar player who graduated from Mumbai University and earned her PhD in Ethnomusicology from Wesleyan University. She has performed at Carnegie Hall, the Royal Albert Hall, and festivals worldwide, creating innovative collaborations between classical raga and electronic soundscapes. Her TED talk on "The Healing Power of Classical Music" has over 3M views.',
        categories: ['MUSIC_AND_PERFORMANCE'],
        expertise: [
          { topic: 'Classical Sitar', years: 20, proficiency: 'master' },
          { topic: 'Composition & Arrangement', years: 15, proficiency: 'expert' },
          { topic: 'Cross-Cultural Fusion', years: 12, proficiency: 'expert' },
        ],
        languages: ['English', 'Hindi', 'Sanskrit'],
        feeMin: 200000,
        feeMax: 400000,
        city: 'Mumbai',
        state: 'Maharashtra',
        travelRequired: 1,
        rating: 4.93,
        ratingCount: 31,
        bookingCount: 18,
        topics: ['The Evolution of Classical Music in the Digital Age', 'Music as Universal Healing', 'Cross-Cultural Artistic Collaboration'],
        achievements: [
          { title: 'Sangeet Natak Akademi Award', issuer: 'Sangeet Natak Akademi', date: '2024-04-12' },
          { title: 'Global Music Fusion Festival Headliner', issuer: 'World Music Council', date: '2023-11-05' },
        ],
        media: [
          { kind: 'video', title: 'Keynote: The Healing Power of Classical Music (2025)', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', durationSec: 1140 },
          { kind: 'audio', title: 'Raga Deepa Dawn - Single', url: 'https://example.com/audio/patel-deepa', durationSec: null },
        ],
      },
      {
        slug: 'prof-daniel-kim',
        displayName: 'Prof. Daniel Kim',
        headline: 'Neuroscientist & Brain-Computer Interface Pioneer',
        shortBio: 'Leading research on neural interfaces that restore mobility and communication for individuals with paralysis.',
        longBio: 'Prof. Daniel Kim directs the Neural Interface Lab at Stanford, developing next-generation brain-computer interfaces that decode motor intentions and restore communication for individuals with paralysis. His work has been featured in Nature and on 60 Minutes. He advises tech companies on responsible neurotechnology deployment.',
        categories: ['SCIENCE_AND_MEDICINE'],
        expertise: [
          { topic: 'Neural Decoding', years: 10, proficiency: 'expert' },
          { topic: 'Brain-Computer Interfaces', years: 8, proficiency: 'expert' },
          { topic: 'Neuroethics', years: 6, proficiency: 'expert' },
        ],
        languages: ['English', 'Korean', 'Mandarin'],
        feeMin: 250000,
        feeMax: 500000,
        city: 'Chennai',
        state: 'Tamil Nadu',
        travelRequired: 1,
        rating: 4.91,
        ratingCount: 42,
        bookingCount: 23,
        topics: ['Decoding Intent from Neural Signals', 'The Future of Human-Augmented Intelligence', 'Neuroethics in the Age of Tech'],
        achievements: [
          { title: 'Breakthrough Prize in Life Sciences', issuer: 'Breakthrough Prize Foundation', date: '2024-09-20' },
          { title: 'Presidential Early Career Award for Scientists', issuer: 'White House', date: '2023-03-15' },
        ],
        media: [
          { kind: 'video', title: 'TEDx: Reading Minds with Technology (2024)', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', durationSec: 980 },
          { kind: 'slides', title: 'NNI Research Overview Deck', url: 'https://example.com/slides/kim-nni', durationSec: null },
        ],
      },
      {
        slug: 'coach-carlos-rodriguez',
        displayName: 'Coach Carlos Rodriguez',
        headline: 'Peak Performance & Resilience Coach',
        shortBio: 'Helps executives and athletes sustain high performance through evidence-based mental training and recovery protocols.',
        longBio: 'Coach Carlos Rodriguez works with Fortune 500 executives and Olympic athletes to develop mental resilience, focus, and recovery systems. Former professional athlete turned coach, he combines sports psychology with neuroplasticity research to create sustainable high-performance frameworks. His retreats are consistently ranked among the world\'s best for executive development.',
        categories: ['HEALTH_AND_WELLNESS'],
        expertise: [
          { topic: 'Mental Resilience', years: 12, proficiency: 'expert' },
          { topic: 'Peak Performance', years: 10, proficiency: 'expert' },
          { topic: 'Recovery & Regeneration', years: 8, proficiency: 'expert' },
        ],
        languages: ['English', 'Spanish', 'Portuguese'],
        feeMin: 160000,
        feeMax: 300000,
        city: 'Kochi',
        state: 'Kerala',
        travelRequired: 1,
        rating: 4.89,
        ratingCount: 47,
        bookingCount: 35,
        topics: ['Sustaining High Performance', 'Neuroplasticity for Executives', 'Reclaiming Focus in the Attention Economy'],
        achievements: [
          { title: 'Top 50 Coaching Influencers', issuer: 'Global Coaching Mag', date: '2024-01-10' },
          { title: 'Olympic Committee Consultation', issuer: 'IOC', date: '2023-07-22' },
        ],
        media: [
          { kind: 'video', title: 'Retreat: Reclaiming Your Focus (2025)', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', durationSec: 1620 },
          { kind: 'audio', title: 'Morning Focus Protocol', url: 'https://example.com/audio/rodriguez-focus', durationSec: null },
        ],
      },
      {
        slug: 'maya-chen',
        displayName: 'Maya Chen',
        headline: 'Experimental Artist & Creative Director',
        shortBio: 'Creates immersive narrative experiences that redefine the boundaries of art, technology, and audience participation.',
        longBio: 'Maya Chen is the creative director of Lumina Studios, producing immersive XR installations that have been showcased at Sundance, Biennale di Venezia, and MoMA. She blends projection mapping, interactive sound, and narrative storytelling to create experiences where the audience becomes co-creator. Her TED talk on "When Art Becomes Experience" has over 4M views.',
        categories: ['CREATIVE_AND_ART'],
        expertise: [
          { topic: 'Immersive Narrative', years: 11, proficiency: 'expert' },
          { topic: 'XR & Interactive Media', years: 9, proficiency: 'expert' },
          { topic: 'Audience Co-Creation', years: 7, proficiency: 'expert' },
        ],
        languages: ['English', 'Mandarin', 'Spanish'],
        feeMin: 180000,
        feeMax: 350000,
        city: 'Jaipur',
        state: 'Rajasthan',
        travelRequired: 1,
        rating: 4.94,
        ratingCount: 28,
        bookingCount: 21,
        topics: ['When Art Becomes Experience', 'The Future of Storytelling', 'Immersive Design Principles'],
        achievements: [
          { title: 'Sundance Immersive Storytelling Award', issuer: 'Sundance Institute', date: '2024-02-15' },
          { title: 'Biennale di Venezia Golden Lion Nominee', issuer: 'La Biennale di Venezia', date: '2023-09-01' },
        ],
        media: [
          { kind: 'video', title: 'Lumina: Interactive Dreams (2025)', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', durationSec: 1200 },
          { kind: 'xr', title: 'Lumina Experience Demo', url: 'https://lumina-studio.example.com/demo', durationSec: null },
        ],
      },
      {
        slug: 'dr-elena-garcia',
        displayName: 'Dr. Elena García',
        headline: 'Climate Policy Architect & Economist',
        shortBio: 'Advises governments and corporations on net-zero transition strategies and climate-risk financial frameworks.',
        longBio: 'Dr. Elena García serves as lead climate economist for the UN Framework on Climate Change, designing net-zero transition pathways for G20 nations. She has authored three books on climate-risk pricing and advises several Fortune 500 boards on decarbonization strategy. Her work bridges hard science, policy, and market mechanisms.',
        categories: ['POLICY_AND_GOVERNANCE'],
        expertise: [
          { topic: 'Net-Zero Transition', years: 14, proficiency: 'expert' },
          { topic: 'Climate Risk Finance', years: 10, proficiency: 'expert' },
          { topic: 'International Climate Policy', years: 12, proficiency: 'expert' },
        ],
        languages: ['English', 'Spanish', 'French', 'Arabic'],
        feeMin: 220000,
        feeMax: 450000,
        city: 'Gurugram',
        state: 'Haryana',
        travelRequired: 1,
        rating: 4.96,
        ratingCount: 38,
        bookingCount: 29,
        topics: ['Designing Net-Zero Economies', 'Climate Risk in Global Markets', 'Paris Agreement Implementation'],
        achievements: [
          { title: 'Nobel Peace Prize Nominee', issuer: 'Norwegian Nobel Committee', date: '2024-10-08' },
          { title: 'UN Climate Action Champion', issuer: 'UNFCCC', date: '2023-11-20' },
        ],
        media: [
          { kind: 'video', title: 'Keynote: The Economics of Survival (2025)', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', durationSec: 1340 },
          { kind: 'slides', title: 'Net-Zero Transition Framework', url: 'https://example.com/slides/garcia-nz', durationSec: null },
        ],
      },
    ];

    // Merge new speakers with existing speakerSeed
    const allSpeakers = [...speakerSeed, ...newSpeakerSeed];

    allSpeakers.forEach((s, index) => {
      const id = deterministicUuid(`speaker:${s.slug}`);
      speakerIds.push({ id, ...s });
      insertSpeaker.run(
        id,
        s.slug,
        s.profileId || null,
        s.displayName,
        s.headline,
        s.shortBio,
        s.longBio,
        JSON.stringify(s.categories),
        JSON.stringify(s.expertise.map((e) => e.topic)),
        JSON.stringify(s.languages),
        VERIFICATION_STATUS.VERIFIED,
        now,
        'Credentials, talk history, and references verified by Admin.',
        JSON.stringify(s.topics),
        s.feeMin,
        s.feeMax,
        s.photoUrl || `/images/speakers/${s.slug}.jpg`,
        s.city,
        s.state || null,
        s.travelRequired,
        SPEAKER_STATUS.ACTIVE,
        s.rating,
        s.ratingCount,
        s.bookingCount,
        now,
        now
      );

      s.categories.forEach((code, cIdx) => {
        if (categoryIdByCode[code]) {
          insertSpeakerCat.run(deterministicUuid(`sp-cat:${s.slug}:${code}`), id, categoryIdByCode[code], cIdx === 0 ? 1 : 0);
        }
      });
      s.expertise.forEach((e, eIdx) => {
        insertExpertise.run(deterministicUuid(`sp-exp:${s.slug}:${eIdx}:${e.topic}`), id, e.topic, e.years, e.proficiency, eIdx + 1);
      });
      s.achievements.forEach((a, aIdx) => {
        insertAchievement.run(deterministicUuid(`sp-ach:${s.slug}:${aIdx}:${a.title}`), id, a.title, a.issuer, a.date);
      });
      s.media.forEach((m, mIdx) => {
        insertMedia.run(deterministicUuid(`sp-med:${s.slug}:${mIdx}:${m.title}`), id, m.kind, m.url, m.title, m.durationSec, mIdx + 1);
      });
      // Seed 3 upcoming open slots per speaker
      [14 + index, 21 + index, 32 + index].forEach((days, slotIdx) => {
        insertAvailability.run(
          deterministicUuid(`sp-avail:${s.slug}:${slotIdx}`),
          id,
          futureDate(days),
          slotIdx % 2 === 0 ? '09:30' : '14:00',
          slotIdx % 2 === 0 ? '12:30' : '17:00',
          'Available for keynote or fireside chat'
        );
      });
    });

    // 4. Seed sample bookings across the 6-step workflow
    const insertBooking = db.prepare(`
      INSERT INTO booking_requests (
        id, reference, customer_id, status, previous_status, status_changed_at,
        event_name, event_type, event_date, timezone, venue_city, venue_address,
        country, expected_audience, audience_type, budget_amount, currency,
        session_duration_min, language, topic_preferences_json, format, notes,
        preferred_speaker_id, admin_review_note, reviewed_by, reviewed_at,
        selected_speaker_id, allocation_status, agreed_amount, tax_amount,
        discount_amount, final_amount, payment_request_id, confirmed_at,
        confirmed_by_id, invoice_id, contact_name, contact_email, contact_phone,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Asia/Kolkata', ?, ?, 'India', ?, ?, ?, 'INR', ?, 'English', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertHistory = db.prepare(`
      INSERT INTO booking_status_history (id, booking_request_id, from_status, to_status, actor_role, actor_id, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertAllocation = db.prepare(`
      INSERT INTO booking_speaker_allocations (id, booking_request_id, speaker_id, profile_id, status, proposed_at, responded_at, response_note, fee_amount, session_terms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertPaymentReq = db.prepare(`
      INSERT INTO payment_requests (
        id, booking_request_id, amount, currency, method, razorpay_order_id,
        status, invoice_number, notes, is_sandbox, expires_at, paid_at, created_at, updated_at
      ) VALUES (?, ?, ?, 'INR', 'UPI', ?, ?, ?, ?, 1, ?, ?, ?, ?)
    `);

    const insertPaymentTxn = db.prepare(`
      INSERT INTO payment_transactions (
        id, payment_request_id, provider, provider_txn_id, provider_order_id,
        event, amount, currency, status, raw_event_json, idempotency_key,
        verified, verified_at, created_at
      ) VALUES (?, ?, 'razorpay', ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?)
    `);

    const insertInvoice = db.prepare(`
      INSERT INTO invoices (id, booking_request_id, number, status, issue_date, subtotal, tax_amount, discount_amount, total_amount, currency, metadata_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?)
    `);

    // Booking 1: Confirmed + Paid + Invoiced (Ananya Rao)
    const b1Id = deterministicUuid('booking:SB-2026-A101');
    const b1PrId = deterministicUuid('payreq:INV-2026-A101');
    const b1InvId = deterministicUuid('invoice:INV-2026-A101');
    insertBooking.run(
      b1Id, 'SB-2026-A101', resolvedCustomerId, BOOKING_STATUS.BOOKING_CONFIRMED, BOOKING_STATUS.PAYMENT_VERIFIED, pastIso(180),
      'TechCorp AI Summit 2026', 'conference', futureDate(28), 'Bengaluru', 'ITC Gardenia Ballroom',
      450, 'Engineering leaders & founders', 300000, 60,
      JSON.stringify(['TECHNOLOGY_AND_AI', 'BUSINESS_LEADERSHIP']), 'keynote',
      'Opening keynote on deploying reliable agentic workflows.',
      speakerIds[0].id, 'Excellent fit. Speaker confirmed availability and terms.', resolvedAdminId, pastIso(320),
      speakerIds[0].id, ALLOCATION_STATUS.CONFIRMED, 220000, 39600, 0, 259600,
      b1PrId, pastIso(180), resolvedAdminId, b1InvId,
      'Sarah Johnson', 'customer@techcorp.com', '+91 98200 20002', pastIso(1440), pastIso(180)
    );
    insertAllocation.run(deterministicUuid('alloc:SB-2026-A101'), b1Id, speakerIds[0].id, resolvedSpeakerUserId, ALLOCATION_STATUS.CONFIRMED, pastIso(300), pastIso(260), 'Excited to deliver the opening keynote.', 220000, '60-min keynote + 15-min Q&A');
    insertPaymentReq.run(b1PrId, b1Id, 259600, 'order_SB_DEMO_A101', PAYMENT_STATUS.CAPTURED, 'INV-2026-A101', 'TechCorp AI Summit keynote fee + 18% GST', new Date(Date.now() + 86400000 * 5).toISOString(), pastIso(200), pastIso(250), pastIso(200));
    insertPaymentTxn.run(deterministicUuid('paytxn:pay_SB_DEMO_A101'), b1PrId, 'pay_SB_DEMO_A101', 'order_SB_DEMO_A101', 'payment.captured', 259600, TRANSACTION_STATUS.SUCCESS, JSON.stringify({ demo: true }), 'idem_demo_a101', 1, pastIso(200), pastIso(200));
    insertInvoice.run(b1InvId, b1Id, 'INV-2026-A101', INVOICE_STATUS.PAID, pastIso(180), 220000, 39600, 0, 259600, JSON.stringify({ eventName: 'TechCorp AI Summit 2026', speakerName: 'Dr. Ananya Rao' }));
    [
      [null, BOOKING_STATUS.SUBMITTED, ROLES.CUSTOMER, resolvedCustomerId, 'Customer submitted booking request', pastIso(1440)],
      [BOOKING_STATUS.SUBMITTED, BOOKING_STATUS.UNDER_REVIEW, ROLES.SUPER_ADMIN, resolvedAdminId, 'Initial curation review started', pastIso(720)],
      [BOOKING_STATUS.UNDER_REVIEW, BOOKING_STATUS.SPEAKER_IDENTIFIED, ROLES.SUPER_ADMIN, resolvedAdminId, 'Dr. Ananya Rao allocated at ₹2,20,000 + GST', pastIso(300)],
      [BOOKING_STATUS.SPEAKER_IDENTIFIED, BOOKING_STATUS.PAYMENT_REQUESTED, ROLES.SUPER_ADMIN, resolvedAdminId, 'Payment link issued to TechCorp', pastIso(250)],
      [BOOKING_STATUS.PAYMENT_REQUESTED, BOOKING_STATUS.PAYMENT_VERIFIED, ROLES.SUPER_ADMIN, resolvedAdminId, 'Razorpay payment verified server-side', pastIso(200)],
      [BOOKING_STATUS.PAYMENT_VERIFIED, BOOKING_STATUS.BOOKING_CONFIRMED, ROLES.SUPER_ADMIN, resolvedAdminId, 'Booking confirmed and invoice issued', pastIso(180)],
    ].forEach(([f, t, role, actor, reason, ts], hIdx) => insertHistory.run(deterministicUuid(`hist:SB-2026-A101:${hIdx}`), b1Id, f, t, role, actor, reason, ts));

    // Booking 2: PAYMENT_REQUESTED — ready for the customer to test checkout right away!
    const b2Id = deterministicUuid('booking:SB-2026-B204');
    const b2PrId = deterministicUuid('payreq:INV-2026-B204');
    insertBooking.run(
      b2Id, 'SB-2026-B204', resolvedCustomerId, BOOKING_STATUS.PAYMENT_REQUESTED, BOOKING_STATUS.SPEAKER_IDENTIFIED, pastIso(90),
      'Leadership Offsite Q1 2027', 'corporate', futureDate(42), 'Mumbai', 'Taj Lands End',
      120, 'Executive leadership team', 350000, 90,
      JSON.stringify(['BUSINESS_LEADERSHIP', 'LEADERSHIP_AND_MANAGEMENT']), 'workshop',
      'Interactive leadership workshop focused on high-trust scaling.',
      speakerIds[1].id, 'Rohan Kapoor confirmed availability; payment link sent.', resolvedAdminId, pastIso(120),
      speakerIds[1].id, ALLOCATION_STATUS.CONFIRMED, 250000, 45000, 15000, 280000,
      b2PrId, null, null, null,
      'Sarah Johnson', 'customer@techcorp.com', '+91 98200 20002', pastIso(600), pastIso(90)
    );
    insertAllocation.run(deterministicUuid('alloc:SB-2026-B204'), b2Id, speakerIds[1].id, null, ALLOCATION_STATUS.CONFIRMED, pastIso(140), pastIso(110), 'Confirmed via bureau coordinator.', 250000, '90-min interactive leadership workshop');
    insertPaymentReq.run(b2PrId, b2Id, 280000, 'order_SB_DEMO_B204', PAYMENT_STATUS.CREATED, 'INV-2026-B204', 'Leadership Offsite workshop fee (₹15,000 loyalty discount applied)', new Date(Date.now() + 86400000 * 3).toISOString(), null, pastIso(90), pastIso(90));
    insertHistory.run(deterministicUuid('hist:SB-2026-B204:0'), b2Id, null, BOOKING_STATUS.SUBMITTED, ROLES.CUSTOMER, resolvedCustomerId, 'Customer submitted booking request', pastIso(600));
    insertHistory.run(deterministicUuid('hist:SB-2026-B204:1'), b2Id, BOOKING_STATUS.SUBMITTED, BOOKING_STATUS.SPEAKER_IDENTIFIED, ROLES.SUPER_ADMIN, resolvedAdminId, 'Rohan Kapoor allocated for offsite workshop', pastIso(140));
    insertHistory.run(deterministicUuid('hist:SB-2026-B204:2'), b2Id, BOOKING_STATUS.SPEAKER_IDENTIFIED, BOOKING_STATUS.PAYMENT_REQUESTED, ROLES.SUPER_ADMIN, resolvedAdminId, 'Payment request INV-2026-B204 issued', pastIso(90));

    // Booking 3: SUBMITTED — waiting for Admin review!
    const b3Id = deterministicUuid('booking:SB-2026-C309');
    insertBooking.run(
      b3Id, 'SB-2026-C309', resolvedCustomerId, BOOKING_STATUS.SUBMITTED, null, pastIso(35),
      'Wellness & Resilience Day', 'seminar', futureDate(55), 'Hyderabad', 'TechCorp Innovation Campus',
      280, 'All-hands engineering & product org', 200000, 60,
      JSON.stringify(['HEALTH_AND_WELLNESS', 'SCIENCE_AND_MEDICINE']), 'keynote',
      'Would love a science-backed session on preventing burnout during product launches.',
      speakerIds[2].id, null, null, null,
      null, null, null, 0, 0, null,
      null, null, null, null,
      'Sarah Johnson', 'customer@techcorp.com', '+91 98200 20002', pastIso(35), pastIso(35)
    );
    insertHistory.run(deterministicUuid('hist:SB-2026-C309:0'), b3Id, null, BOOKING_STATUS.SUBMITTED, ROLES.CUSTOMER, resolvedCustomerId, 'Customer submitted booking request', pastIso(35));

    // Booking 4: UNDER_REVIEW — TEDx event
    const b4Id = deterministicUuid('booking:SB-2026-D412');
    insertBooking.run(
      b4Id, 'SB-2026-D412', resolvedCustomerId, BOOKING_STATUS.UNDER_REVIEW, BOOKING_STATUS.SUBMITTED, pastIso(150),
      'TEDx Indiranagar Annual Edition', 'tedx', futureDate(70), 'Bengaluru', 'Chowdiah Memorial Hall',
      800, 'Public TEDx audience & students', 160000, 18,
      JSON.stringify(['CREATIVE_AND_ART', 'MOTIVATION_AND_INSPIRATION']), 'keynote',
      '18-minute signature talk on design and storytelling.',
      speakerIds[4].id, 'Checking travel availability and rehearsal dates.', resolvedAdminId, pastIso(150),
      null, null, null, 0, 0, null,
      null, null, null, null,
      'Sarah Johnson', 'customer@techcorp.com', '+91 98200 20002', pastIso(480), pastIso(150)
    );
    insertHistory.run(deterministicUuid('hist:SB-2026-D412:0'), b4Id, null, BOOKING_STATUS.SUBMITTED, ROLES.CUSTOMER, resolvedCustomerId, 'Customer submitted booking request', pastIso(480));
    insertHistory.run(deterministicUuid('hist:SB-2026-D412:1'), b4Id, BOOKING_STATUS.SUBMITTED, BOOKING_STATUS.UNDER_REVIEW, ROLES.SUPER_ADMIN, resolvedAdminId, 'Moved to curation review', pastIso(150));

    // 5. Testimonials
    const insertTestimonial = db.prepare(`
      INSERT INTO testimonials (id, speaker_id, booking_request_id, customer_name, customer_role, rating, body, is_published, approved_by_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `);
    insertTestimonial.run(deterministicUuid('testimonial:1'), speakerIds[0].id, b1Id, 'Sarah Johnson', 'VP of Events, TechCorp India', 5, 'Dr. Ananya Rao delivered the highest-rated keynote in our summit’s history. The bureau handled every detail seamlessly.', resolvedAdminId, pastIso(100));
    insertTestimonial.run(deterministicUuid('testimonial:2'), speakerIds[1].id, null, 'Devika Krishnan', 'COO, Meridian Ventures', 5, 'Rohan cut straight through fluff and gave our leadership team frameworks we still use in weekly exec reviews.', resolvedAdminId, pastIso(2000));
    insertTestimonial.run(deterministicUuid('testimonial:3'), speakerIds[2].id, null, 'Arjun Malhotra', 'Head of People, FinStack', 5, 'Dr. Meera Nair balanced clinical rigor with warmth. Months later, our teams still practice her focus sprint habits.', resolvedAdminId, pastIso(4000));

    // 6. Notifications
    const insertNotification = db.prepare(`
      INSERT INTO notifications (id, profile_id, booking_request_id, type, channel, title, body, sent_at, created_at)
      VALUES (?, ?, ?, ?, 'IN_APP', ?, ?, ?, ?)
    `);
    insertNotification.run(deterministicUuid('notif:1'), resolvedCustomerId, b2Id, NOTIFICATION_TYPE.PAYMENT_REQUESTED, 'Payment requested for SB-2026-B204', 'Rohan Kapoor is confirmed for Leadership Offsite Q1 2027. Complete payment of ₹2,80,000 to lock the booking.', pastIso(90), pastIso(90));
    insertNotification.run(deterministicUuid('notif:2'), resolvedCustomerId, b1Id, NOTIFICATION_TYPE.BOOKING_CONFIRMED, 'Booking confirmed: SB-2026-A101', 'Your keynote with Dr. Ananya Rao is officially confirmed. Invoice INV-2026-A101 is ready.', pastIso(180), pastIso(180));
    insertNotification.run(deterministicUuid('notif:3'), resolvedAdminId, b3Id, NOTIFICATION_TYPE.BOOKING_SUBMITTED, 'New booking request SB-2026-C309', 'Sarah Johnson submitted Wellness & Resilience Day for review.', pastIso(35), pastIso(35));
    insertNotification.run(deterministicUuid('notif:4'), resolvedSpeakerUserId, b1Id, NOTIFICATION_TYPE.BOOKING_CONFIRMED, 'Confirmed keynote: TechCorp AI Summit 2026', 'Your booking SB-2026-A101 in Bengaluru is confirmed.', pastIso(180), pastIso(180));

    // 7. Support ticket
    db.prepare(`
      INSERT INTO support_tickets (id, profile_id, booking_request_id, subject, description, status, priority, created_at)
      VALUES (?, ?, ?, ?, ?, 'OPEN', 'NORMAL', ?)
    `).run(deterministicUuid('ticket:1'), resolvedCustomerId, b2Id, 'AV rider requirements for Mumbai workshop', 'Could you confirm whether Rohan Kapoor prefers wireless lapel mic or handheld?', pastIso(60));

    // 8. Admin activity logs
    const insertLog = db.prepare(`
      INSERT INTO admin_activity_logs (id, actor_id, actor_role, action, resource, resource_id, after_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertLog.run(deterministicUuid('log:1'), resolvedAdminId, ROLES.SUPER_ADMIN, 'BOOKING_CONFIRMED', 'booking_request', b1Id, JSON.stringify({ reference: 'SB-2026-A101', invoice: 'INV-2026-A101' }), pastIso(180));
    insertLog.run(deterministicUuid('log:2'), resolvedAdminId, ROLES.SUPER_ADMIN, 'PAYMENT_REQUEST_ISSUED', 'payment_request', b2PrId, JSON.stringify({ reference: 'SB-2026-B204', amount: 280000 }), pastIso(90));
    insertLog.run(deterministicUuid('log:3'), resolvedAdminId, ROLES.SUPER_ADMIN, 'SPEAKER_VERIFIED', 'speaker', speakerIds[0].id, JSON.stringify({ speaker: 'Dr. Ananya Rao' }), pastIso(1200));

    // 9. Platform settings
    const insertSetting = db.prepare(`
      INSERT OR IGNORE INTO platform_settings (id, key, value_json, description, updated_by_id, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertSetting.run(deterministicUuid('setting:platform_name'), 'platform_name', JSON.stringify('Speaker Booker'), 'Public brand name', resolvedAdminId, now);
    insertSetting.run(deterministicUuid('setting:default_gst_percent'), 'default_gst_percent', JSON.stringify(18), 'Default GST tax rate (%) applied to payment requests', resolvedAdminId, now);
    insertSetting.run(deterministicUuid('setting:booking_review_sla_hours'), 'booking_review_sla_hours', JSON.stringify(48), 'Expected SLA hours for Admin curation review', resolvedAdminId, now);
    insertSetting.run(deterministicUuid('setting:support_email'), 'support_email', JSON.stringify('curator@speakerbooker.com'), 'Bureau curator contact email', resolvedAdminId, now);

    // 10. Seed default FAQs & platform highlight content
    const insertContent = db.prepare(`
      INSERT OR IGNORE INTO site_content (id, slug, section, title, body, is_active, sort_order, updated_by_id, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
    `);
    [
      ['faq-approval', 'faq', 'Can I directly book or reserve a speaker without admin approval?', 'No. Every request passes through our Admin curator who personally contacts the speaker, confirms availability, agrees session terms and pricing, and issues the final confirmation after payment verification.'],
      ['faq-tedx', 'faq', 'Are listed speakers officially endorsed by TED or TEDx?', 'No. Speaker Booker is an independent curated bureau and is not affiliated with or endorsed by TED or TEDx. TEDx experience is referenced only when independently verified for a speaker.'],
      ['faq-payment', 'faq', 'How are payments secured and verified?', 'Payments are processed via Razorpay (UPI, cards, net banking) or HMAC-verified sandbox mode in development. Bookings are never marked confirmed from frontend callbacks—only server-side signature/webhook verification unlocks final confirmation.'],
      ['faq-privacy', 'faq', 'Will I receive a speaker’s personal phone number or internal pricing?', 'Never. Speaker contact details and internal negotiation notes remain private by default and are strictly excluded from all public APIs.'],
      ['faq-refund', 'faq', 'Can I request a cancellation or refund after payment?', 'Yes. You can submit a cancellation or refund request from My Bookings. For cancellations made after payment, a 10% cancellation and processing fee is deducted and the remaining 90% is eligible for refund after Admin review, per our Cancellation and Refund Policy.'],
    ].forEach(([slug, section, title, body], idx) => {
      insertContent.run(deterministicUuid(`content:${slug}`), slug, section, title, body, idx + 1, resolvedAdminId, now);
    });

    // Mark seeded TEDx speakers
    db.prepare(`UPDATE speakers SET is_tedx_speaker = 1, tedx_talks = 'Independent TEDx keynote talk verified by bureau.' WHERE slug IN ('dr-ananya-rao', 'prof-daniel-kim', 'maya-chen')`).run();

    ensurePlatformSeedData(db);

    return { seeded: true, speakers: speakerIds.length, bookings: 4 };
  });
}

// Purely additive & idempotent bootstrap for permissions, 3 individual sub-admins,
// 17 email templates, and customer-care settings. Never overwrites existing accounts/passwords!
export function ensurePlatformSeedData(db = getDb()) {
  const now = nowIso();

  // 1. Ensure 8 permission definitions
  const insPerm = db.prepare(`INSERT OR IGNORE INTO permissions (key, name, description) VALUES (?, ?, ?)`);
  for (const p of PERMISSION_DEFINITIONS) {
    insPerm.run(p.key, p.name, p.description);
  }

  // 2. Ensure 17 reusable email templates
  ensureDefaultEmailTemplates(db);

  // 3. Ensure editable customer-care & quotation defaults (INSERT OR IGNORE never overwrites Admin edits)
  const insSetting = db.prepare(`
    INSERT OR IGNORE INTO platform_settings (id, key, value_json, description, updated_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  [
    ['organization_name', 'Speaker Booker', 'Organization display name on emails and PDFs'],
    ['customer_care_email', 'support@speakerbooker.in', 'Customer-care email included in payment instructions'],
    ['customer_care_phone', '+91 98200 10001', 'Customer-care phone included in payment instructions'],
    ['support_hours', 'Mon–Sat, 9:30 AM – 6:30 PM IST', 'Customer-care working hours'],
    ['office_city', 'New Delhi, India', 'Office city shown on Contact & footer'],
    ['accepted_payment_methods', 'NEFT / RTGS / IMPS Bank Transfer, UPI, Cheque (coordinated via Customer Care)', 'Accepted manual payment methods'],
    ['payment_instructions', 'Please contact our customer-care team with your booking reference and quotation number to receive payment instructions. After payment is made, submit your reference number or upload payment proof in your dashboard for manual verification.', 'Instructions sent in payment instruction emails'],
    ['default_tax_percent', 18, 'Default GST percentage pre-filled on draft quotations'],
  ].forEach(([key, val, desc]) => {
    insSetting.run(deterministicUuid(`setting:${key}`), key, JSON.stringify(val), desc, now);
  });

  // 4. Mark top 4 active speakers featured if none marked yet
  const featCount = db.prepare('SELECT COUNT(*) AS c FROM speakers WHERE is_featured = 1 AND soft_deleted_at IS NULL').get().c;
  if (featCount === 0) {
    db.prepare(`
      UPDATE speakers SET is_featured = 1
      WHERE id IN (
        SELECT id FROM speakers WHERE is_public = 1 AND speaker_status = 'ACTIVE' AND soft_deleted_at IS NULL
        ORDER BY rating_average DESC LIMIT 4
      )
    `).run();
  }

  // 5. Ensure the 3 individually authenticated Sub-Admin accounts exist (never modifies existing users!)
  const subAdmins = [
    {
      email: 'daughter@speakerbooker.com',
      fullName: 'Sub-Admin (Daughter)',
      jobTitle: 'Operations & Quotation Coordinator',
      defaultPerms: ['speakers', 'customers', 'quotations', 'bookings', 'emails'],
    },
    {
      email: 'rudraksh@speakerbooker.com',
      fullName: 'Rudraksh',
      jobTitle: 'Speaker & Booking Coordinator',
      defaultPerms: ['speakers', 'quotations', 'bookings', 'payments'],
    },
    {
      email: 'dayanand@speakerbooker.com',
      fullName: 'Dayanand',
      jobTitle: 'Accounts & Verification Coordinator',
      defaultPerms: ['customers', 'quotations', 'payments', 'refunds', 'reports'],
    },
  ];

  const defaultPwHash = hashPassword(process.env.SUB_ADMIN_DEFAULT_PASSWORD || 'SubAdmin@1234');
  for (const sa of subAdmins) {
    const existing = db.prepare('SELECT id FROM profiles WHERE email = ?').get(sa.email);
    const id = existing ? existing.id : deterministicUuid(`profile:${sa.email}`);
    if (!existing) {
      db.prepare(`
        INSERT OR IGNORE INTO profiles (
          id, email, password_hash, full_name, job_title, company_name, organization,
          is_email_verified, user_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'Speaker Booker', 'Speaker Booker Bureau', 1, 'ACTIVE', ?, ?)
      `).run(id, sa.email, defaultPwHash, sa.fullName, sa.jobTitle, now, now);

      db.prepare(`
        INSERT OR IGNORE INTO user_roles (id, profile_id, role, is_active, assigned_at)
        VALUES (?, ?, ?, 1, ?)
      `).run(deterministicUuid(`role:${sa.email}:SUB_ADMIN`), id, ROLES.SUB_ADMIN, now);

      const insSubPerm = db.prepare(`
        INSERT OR IGNORE INTO sub_admin_permissions (id, profile_id, permission_key, granted, updated_at)
        VALUES (?, ?, ?, ?, ?)
      `);
      for (const p of PERMISSION_DEFINITIONS) {
        insSubPerm.run(
          deterministicUuid(`subperm:${sa.email}:${p.key}`),
          id,
          p.key,
          sa.defaultPerms.includes(p.key) ? 1 : 0,
          now
        );
      }
    }
  }
}

// Allow running directly: `node src/db/seed.js`
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const result = seedDatabase({ force: false });
  console.log('[seed]', result);
}
