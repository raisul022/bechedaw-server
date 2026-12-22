import { connectDB } from '../config/db.js';
import { getAuth } from '../config/auth.js';

async function seed() {
  const db = await connectDB();
  const auth = getAuth();

  console.log('Seeding Bechedaw.com database...');

  async function ensureUser(params: {
    name: string;
    email: string;
    password: string;
    role: 'admin' | 'user' | 'seller';
    sellerStatus?: 'pending' | 'approved' | 'rejected';
    profileImage: string;
    phone: string;
    address: string;
    businessName?: string;
    businessDescription?: string;
  }) {
    const existing = await db.collection('users').findOne({ email: params.email });
    if (existing) {
      await db.collection('users').updateOne(
        { _id: existing._id },
        {
          $set: {
            role: params.role,
            sellerStatus: params.sellerStatus ?? null,
            profileImage: params.profileImage,
            phone: params.phone,
            address: params.address,
            businessName: params.businessName || '',
            businessDescription: params.businessDescription || '',
          },
        }
      );
      return String(existing._id);
    }

    const res = await auth.api.signUpEmail({
      body: {
        name: params.name,
        email: params.email,
        password: params.password,
      },
    });

    const userId = res.user.id;
    await db.collection('users').updateOne(
      { email: params.email },
      {
        $set: {
          role: params.role,
          sellerStatus: params.sellerStatus ?? null,
          profileImage: params.profileImage,
          image: params.profileImage,
          phone: params.phone,
          address: params.address,
          businessName: params.businessName || '',
          businessDescription: params.businessDescription || '',
          isBanned: false,
          wishlist: [],
        },
      }
    );
    return userId;
  }

  const adminId = await ensureUser({
    name: 'Tariq Mahmud (Admin)',
    email: 'admin@bechedaw.com',
    password: 'Password123',
    role: 'admin',
    profileImage: 'https://images.unsplash.com/photo-1560250097-0b93528c311a?w=200&q=80',
    phone: '+8801711000001',
    address: 'Banani, Dhaka',
  });

  const sellerId = await ensureUser({
    name: 'Nadia Rahman',
    email: 'seller@bechedaw.com',
    password: 'Password123',
    role: 'seller',
    sellerStatus: 'approved',
    profileImage: 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?w=200&q=80',
    phone: '+8801711000002',
    address: 'Dhanmondi, Dhaka',
    businessName: 'Dhaka Tech & Living',
    businessDescription: 'Verified pre-owned electronics, studio gear, and curated home essentials.',
  });

  const pendingSellerId = await ensureUser({
    name: 'Rafiqul Islam',
    email: 'pending@bechedaw.com',
    password: 'Password123',
    role: 'seller',
    sellerStatus: 'pending',
    profileImage: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=200&q=80',
    phone: '+8801711000003',
    address: 'Agrabad, Chattogram',
    businessName: 'Port City Finds',
    businessDescription: 'Quality used bicycles and outdoor gear in Chattogram.',
  });

  const buyerId = await ensureUser({
    name: 'Ayman Chowdhury',
    email: 'buyer@bechedaw.com',
    password: 'Password123',
    role: 'user',
    profileImage: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=200&q=80',
    phone: '+8801711000004',
    address: 'Uttara, Dhaka',
  });

  // Seed Categories
  const categoryData = [
    {
      name: 'Electronics',
      description: 'Smartphones, laptops, cameras, headphones, and verified pre-owned gadgets.',
      image: 'https://images.unsplash.com/photo-1498049794561-7780e7231661?w=600&q=80',
      isActive: true,
    },
    {
      name: 'Furniture',
      description: 'Sofas, ergonomic chairs, study desks, bookshelves, and home decor.',
      image: 'https://images.unsplash.com/photo-1555041469-a586c61ea9bc?w=600&q=80',
      isActive: true,
    },
    {
      name: 'Vehicles',
      description: 'Motorcycles, bicycles, electric scooters, and car accessories.',
      image: 'https://images.unsplash.com/photo-1485965120184-e220f721d03e?w=600&q=80',
      isActive: true,
    },
    {
      name: 'Books',
      description: 'Academic textbooks, fiction novels, tech books, and rare editions.',
      image: 'https://images.unsplash.com/photo-1512820790803-83ca734da794?w=600&q=80',
      isActive: true,
    },
    {
      name: 'Fashion',
      description: 'Watches, sneakers, jackets, bags, and gently worn designer apparel.',
      image: 'https://images.unsplash.com/photo-1445205170230-053b83016050?w=600&q=80',
      isActive: true,
    },
    {
      name: 'Home Appliances',
      description: 'Coffee makers, air purifiers, microwaves, and kitchen essentials.',
      image: 'https://images.unsplash.com/photo-1556911220-bff31c812dba?w=600&q=80',
      isActive: true,
    },
  ];

  const categoryIds: Record<string, string> = {};
  for (const cat of categoryData) {
    const existing = await db.collection('categories').findOne({ name: cat.name });
    if (existing) {
      categoryIds[cat.name] = String(existing._id);
    } else {
      const ins = await db.collection('categories').insertOne({ ...cat, createdAt: new Date() });
      categoryIds[cat.name] = String(ins.insertedId);
    }
  }

  // Seed Listings (only if listings collection is empty)
  const existingListings = await db.collection('listings').countDocuments();
  let insertedListings: Array<{ _id: string; title: string; price: number }> = [];

  if (existingListings === 0) {
    const now = new Date();
    const listingsSeed = [
      {
        title: 'iPhone 13 128GB Midnight (Factory Unlocked)',
        description:
          'Well-maintained iPhone 13 with 89% battery health, original box, and Lightning cable. No scratches on screen.',
        images: ['https://images.unsplash.com/photo-1632661674596-df8be070a5c5?w=800&q=80'],
        price: 46500,
        categoryId: categoryIds['Electronics'],
        condition: 'like-new',
        location: 'Dhanmondi, Dhaka',
        sellerId,
        status: 'approved',
        isFeatured: true,
        views: 142,
        createdAt: new Date(now.getTime() - 86400000 * 6),
        updatedAt: now,
      },
      {
        title: 'Apple MacBook Air M1 2020 (8GB / 256GB)',
        description:
          'Space Gray MacBook Air M1 in pristine condition. Battery cycle count only 115. Ideal for developers and students.',
        images: ['https://images.unsplash.com/photo-1611186871348-b1ce696e52c9?w=800&q=80'],
        price: 68000,
        categoryId: categoryIds['Electronics'],
        condition: 'used',
        location: 'Banani, Dhaka',
        sellerId,
        status: 'approved',
        isFeatured: true,
        views: 230,
        createdAt: new Date(now.getTime() - 86400000 * 5),
        updatedAt: now,
      },
      {
        title: 'Sony WH-1000XM4 Wireless Noise Cancelling Headphones',
        description:
          'Matte Black Sony XM4 with carrying case and airplane adapter. Ear cushions replaced last month.',
        images: ['https://images.unsplash.com/photo-1618366712010-f4ae9c647dcb?w=800&q=80'],
        price: 18500,
        categoryId: categoryIds['Electronics'],
        condition: 'like-new',
        location: 'Gulshan, Dhaka',
        sellerId,
        status: 'approved',
        isFeatured: true,
        views: 98,
        createdAt: new Date(now.getTime() - 86400000 * 4),
        updatedAt: now,
      },
      {
        title: 'iPhone SE (3rd Gen) 64GB Starlight',
        description:
          'Compact 5G iPhone in great working order. Touch ID works flawlessly, 86% battery health.',
        images: ['https://images.unsplash.com/photo-1592750475338-74b7b21085ab?w=800&q=80'],
        price: 26500,
        categoryId: categoryIds['Electronics'],
        condition: 'used',
        location: 'Mirpur, Dhaka',
        sellerId,
        status: 'approved',
        isFeatured: false,
        views: 115,
        createdAt: new Date(now.getTime() - 86400000 * 4),
        updatedAt: now,
      },
      {
        title: 'Ergonomic Mesh Office Chair with Lumbar Support',
        description:
          'Breathable mesh back, adjustable armrests and headrest. Used for 8 months in a smoke-free home office.',
        images: ['https://images.unsplash.com/photo-1580480055273-228ff5388ef8?w=800&q=80'],
        price: 9500,
        categoryId: categoryIds['Furniture'],
        condition: 'like-new',
        location: 'Uttara, Dhaka',
        sellerId,
        status: 'approved',
        isFeatured: true,
        views: 74,
        createdAt: new Date(now.getTime() - 86400000 * 3),
        updatedAt: now,
      },
      {
        title: 'Solid Teak Wood 4-Seater Dining Table',
        description:
          'Handcrafted Chittagong teak wood dining table with 4 cushioned chairs. Minor polish wear, structurally solid.',
        images: ['https://images.unsplash.com/photo-1617806118233-18e1de247200?w=800&q=80'],
        price: 24000,
        categoryId: categoryIds['Furniture'],
        condition: 'used',
        location: 'Bashundhara, Dhaka',
        sellerId,
        status: 'approved',
        isFeatured: false,
        views: 64,
        createdAt: new Date(now.getTime() - 86400000 * 3),
        updatedAt: now,
      },
      {
        title: 'Phoenix 26" Mountain Bike (21-Speed Shimano)',
        description:
          'Recently serviced mountain bike with dual disc brakes and brand new tires. Ready for city commuting.',
        images: ['https://images.unsplash.com/photo-1532298229144-0ec0c57515c7?w=800&q=80'],
        price: 11200,
        categoryId: categoryIds['Vehicles'],
        condition: 'refurbished',
        location: 'Mohammadpur, Dhaka',
        sellerId,
        status: 'approved',
        isFeatured: true,
        views: 155,
        createdAt: new Date(now.getTime() - 86400000 * 2),
        updatedAt: now,
      },
      {
        title: 'Designing Data-Intensive Applications + Clean Code Bundle',
        description:
          'Two essential software engineering hardcovers in near-mint condition with zero highlighting.',
        images: ['https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=800&q=80'],
        price: 1850,
        categoryId: categoryIds['Books'],
        condition: 'like-new',
        location: 'Nilkhet, Dhaka',
        sellerId,
        status: 'approved',
        isFeatured: false,
        views: 89,
        createdAt: new Date(now.getTime() - 86400000 * 2),
        updatedAt: now,
      },
      {
        title: 'Seiko 5 Automatic Mechanical Watch (SNK809)',
        description:
          'Classic field watch with exhibition caseback and nylon strap. Keeps accurate time.',
        images: ['https://images.unsplash.com/photo-1524592094714-0f0654e20314?w=800&q=80'],
        price: 12500,
        categoryId: categoryIds['Fashion'],
        condition: 'like-new',
        location: 'Sylhet',
        sellerId,
        status: 'approved',
        isFeatured: true,
        views: 112,
        createdAt: new Date(now.getTime() - 86400000 * 1),
        updatedAt: now,
      },
      {
        title: 'DeLonghi Espresso & Cappuccino Maker',
        description:
          '15-bar pump pressure espresso machine with milk frother wand. Descaled and cleaned.',
        images: ['https://images.unsplash.com/photo-1517668808822-9ebb02f2a0e6?w=800&q=80'],
        price: 14500,
        categoryId: categoryIds['Home Appliances'],
        condition: 'refurbished',
        location: 'Dhanmondi, Dhaka',
        sellerId,
        status: 'approved',
        isFeatured: false,
        views: 53,
        createdAt: new Date(now.getTime() - 86400000 * 1),
        updatedAt: now,
      },
      {
        title: 'Canon EOS M50 Mark II Mirrorless Camera Kit',
        description:
          'Includes 15-45mm kit lens, 2 batteries, and 64GB SD card. Shutter count under 4,000.',
        images: ['https://images.unsplash.com/photo-1516035069371-29a1b244cc32?w=800&q=80'],
        price: 54000,
        categoryId: categoryIds['Electronics'],
        condition: 'like-new',
        location: 'Chattogram',
        sellerId,
        status: 'approved',
        isFeatured: false,
        views: 78,
        createdAt: now,
        updatedAt: now,
      },
      {
        title: 'Keychron K2 Wireless Mechanical Keyboard (Brown Switches)',
        description:
          '75% layout RGB backlit mechanical keyboard, Mac & Windows compatible. Pending admin review demo.',
        images: ['https://images.unsplash.com/photo-1595225476474-87563907a212?w=800&q=80'],
        price: 6800,
        categoryId: categoryIds['Electronics'],
        condition: 'new',
        location: 'Dhanmondi, Dhaka',
        sellerId,
        status: 'pending',
        isFeatured: false,
        views: 5,
        createdAt: now,
        updatedAt: now,
      },
    ];

    const ins = await db.collection('listings').insertMany(listingsSeed);
    insertedListings = listingsSeed.map((l, idx) => ({
      _id: String(ins.insertedIds[idx]),
      title: l.title,
      price: l.price,
    }));
  }

  // Seed a pending Seller Application for pending@bechedaw.com
  const existingApp = await db.collection('sellerApplications').countDocuments();
  if (existingApp === 0) {
    await db.collection('sellerApplications').insertOne({
      userId: pendingSellerId,
      businessName: 'Port City Finds',
      businessDescription: 'Quality used bicycles and outdoor gear in Chattogram.',
      nidOrDocument: 'NID-1994152008812',
      status: 'pending',
      reviewedBy: null,
      reviewedAt: null,
      createdAt: new Date(),
    });
  }

  // Seed a completed Order + Payment + Review for buyer@bechedaw.com
  const existingOrders = await db.collection('orders').countDocuments();
  if (existingOrders === 0 && insertedListings.length > 0) {
    const sampleItem = insertedListings[7] || insertedListings[0];
    const orderRes = await db.collection('orders').insertOne({
      buyerId,
      sellerId,
      listingId: sampleItem._id,
      listingSnapshot: {
        title: sampleItem.title,
        price: sampleItem.price,
        image: 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=800&q=80',
        condition: 'like-new',
        location: 'Nilkhet, Dhaka',
      },
      amount: sampleItem.price,
      status: 'delivered',
      paymentStatus: 'paid',
      shippingAddress: {
        fullName: 'Ayman Chowdhury',
        phone: '+8801711000004',
        address: 'House 14, Road 7, Sector 4, Uttara',
        city: 'Dhaka',
      },
      createdAt: new Date(Date.now() - 86400000 * 10),
      updatedAt: new Date(Date.now() - 86400000 * 5),
    });

    const orderId = String(orderRes.insertedId);

    await db.collection('payments').insertOne({
      orderId,
      buyerId,
      sellerId,
      transactionId: 'TXN-SEED90210A',
      amount: sampleItem.price,
      method: 'stripe',
      status: 'paid',
      gatewayResponse: { id: 'seed_session_1', payment_status: 'paid' },
      createdAt: new Date(Date.now() - 86400000 * 10),
      verifiedAt: new Date(Date.now() - 86400000 * 10),
    });

    await db.collection('reviews').insertOne({
      orderId,
      reviewerId: buyerId,
      sellerId,
      listingId: sampleItem._id,
      listingTitle: sampleItem.title,
      rating: 5,
      comment:
        'Super smooth transaction! Item matched the description 100% and delivery was right on time.',
      createdAt: new Date(Date.now() - 86400000 * 4),
    });
  }

  console.log('Seed complete!');
  console.log('Admin: admin@bechedaw.com / Password123');
  console.log('Seller (Approved): seller@bechedaw.com / Password123');
  console.log('Seller (Pending): pending@bechedaw.com / Password123');
  console.log('Buyer: buyer@bechedaw.com / Password123');
  console.log('Admin ID:', adminId);
  process.exit(0);
}

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
