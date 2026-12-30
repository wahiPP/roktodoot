"""Seed simulated Bangladesh dataset: hospitals across divisions, blood banks and donors.

All demo donor people, phone numbers and blood banks here are simulated (SRS 9.4).
Hospital coordinates are approximate (DGHS/OSM/Wikipedia references).
Run:  python -m app.seed
"""

import random
from datetime import date, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from . import db as dbmod
from .models import BloodBank, DonorProfile, Hospital, User

# (name, aliases, lat, lng, city)
HOSPITALS = [
    # --- Dhaka ---
    (
        "Dhaka Medical College Hospital",
        ["dmch", "dhaka medical", "dhaka medical college", "ঢাকা মেডিকেল", "ঢামেক"],
        23.7256,
        90.3976,
        "Dhaka",
    ),
    (
        "Bangabandhu Sheikh Mujib Medical University (PG)",
        ["bsmmu", "pg hospital", "pg", "পিজি", "পিজি হাসপাতাল"],
        23.7389,
        90.3950,
        "Dhaka",
    ),
    ("Square Hospital", ["square", "স্কয়ার", "স্কয়ার হাসপাতাল"], 23.7525, 90.3814, "Dhaka"),
    ("Evercare Hospital Dhaka", ["evercare", "apollo", "এভারকেয়ার", "অ্যাপোলো"], 23.8103, 90.4310, "Dhaka"),
    ("United Hospital", ["united", "united hospital", "ইউনাইটেড"], 23.8045, 90.4155, "Dhaka"),
    ("Labaid Specialized Hospital", ["labaid", "ল্যাবএইড"], 23.7419, 90.3830, "Dhaka"),
    ("Ibn Sina Hospital Dhanmondi", ["ibn sina", "ibnsina", "ইবনে সিনা"], 23.7510, 90.3720, "Dhaka"),
    ("Popular Medical College Hospital", ["popular", "পপুলার"], 23.7390, 90.3820, "Dhaka"),
    ("Holy Family Red Crescent Hospital", ["holy family", "হলি ফ্যামিলি"], 23.7470, 90.4040, "Dhaka"),
    ("Mugda Medical College Hospital", ["mugda", "মুগদা"], 23.7316, 90.4295, "Dhaka"),
    ("Kurmitola General Hospital", ["kurmitola", "কুর্মিটোলা"], 23.8195, 90.4060, "Dhaka"),
    (
        "Shaheed Suhrawardy Medical College Hospital",
        ["suhrawardy", "sohrawardi", "সোহরাওয়ার্দী"],
        23.7697,
        90.3713,
        "Dhaka",
    ),
    ("Dhaka Shishu Hospital", ["shishu", "shishu hospital", "শিশু হাসপাতাল"], 23.7731, 90.3683, "Dhaka"),
    ("Uttara Adhunik Medical College Hospital", ["uttara adhunik", "উত্তরা আধুনিক"], 23.8740, 90.3850, "Dhaka"),
    (
        "Kuwait Bangladesh Friendship Government Hospital",
        ["kuwait", "kuwait maitree", "কুয়েত মৈত্রী"],
        23.8690,
        90.3990,
        "Dhaka",
    ),
    (
        "National Institute of Cardiovascular Diseases",
        ["nicvd", "heart foundation hospital", "হৃদরোগ ইনস্টিটিউট"],
        23.7700,
        90.3700,
        "Dhaka",
    ),
    # --- Kishoreganj ---
    (
        "Itna Upazila Health Complex",
        ["itna", "itna hospital", "itna health complex", "ইটনা", "ইটনা হাসপাতাল", "ইটনা উপজেলা স্বাস্থ্য কমপ্লেক্স"],
        24.5268,
        91.0959,
        "Kishoreganj",
    ),
    (
        "Shaheed Syed Nazrul Islam Medical College Hospital",
        ["syed nazrul", "ssnimch", "kishoreganj medical", "সৈয়দ নজরুল", "কিশোরগঞ্জ মেডিকেল"],
        24.4145,
        90.7857,
        "Kishoreganj",
    ),
    (
        "Kishoreganj 250 Bed General Hospital",
        ["kishoreganj sadar", "kishoreganj general", "kishoreganj 250", "কিশোরগঞ্জ সদর", "কিশোরগঞ্জ হাসপাতাল", "কিশোরগঞ্জ জেনারেল"],
        24.4340,
        90.7857,
        "Kishoreganj",
    ),
    (
        "Mithamain Upazila Health Complex",
        ["mithamain", "mithamoin", "মিঠামইন", "মিঠামইন হাসপাতাল"],
        24.4150,
        91.0512,
        "Kishoreganj",
    ),
    (
        "Austagram Upazila Health Complex",
        ["austagram", "ashtagram", "অষ্টগ্রাম", "অষ্টগ্রাম হাসপাতাল"],
        24.2736,
        91.1044,
        "Kishoreganj",
    ),
    (
        "Bhairab Upazila Health Complex",
        ["bhairab", "ভৈরব", "ভৈরব হাসপাতাল"],
        24.0643,
        90.9867,
        "Kishoreganj",
    ),
    # --- Chattogram Division ---
    (
        "Chittagong Medical College Hospital",
        ["cmch", "chittagong medical", "chattogram medical", "চট্টগ্রাম মেডিকেল", "চমেক"],
        22.3593,
        91.8308,
        "Chattogram",
    ),
    (
        "Cumilla Medical College Hospital",
        ["cumilla medical", "comilla medical", "কুমিল্লা মেডিকেল", "কুমেক"],
        23.4523,
        91.2024,
        "Cumilla",
    ),
    (
        "Cox's Bazar Medical College Hospital",
        ["coxs bazar medical", "cox's bazar hospital", "কক্সবাজার মেডিকেল", "কক্সবাজার হাসপাতাল"],
        21.4206,
        92.0149,
        "Cox's Bazar",
    ),
    # --- Rajshahi Division ---
    (
        "Rajshahi Medical College Hospital",
        ["rmch", "rajshahi medical", "রাজশাহী মেডিকেল", "রামেক"],
        24.3720,
        88.5864,
        "Rajshahi",
    ),
    (
        "Shaheed Ziaur Rahman Medical College Hospital",
        ["szmch", "bogura medical", "bogra medical", "বগুড়া মেডিকেল"],
        24.8280,
        89.3531,
        "Bogura",
    ),
    # --- Sylhet Division ---
    (
        "Sylhet MAG Osmani Medical College Hospital",
        ["osmani", "somch", "sylhet medical", "ওসমানী মেডিকেল", "সিলেট মেডিকেল"],
        24.9004,
        91.8532,
        "Sylhet",
    ),
    # --- Khulna Division ---
    (
        "Khulna Medical College Hospital",
        ["kmch", "khulna medical", "খুলনা মেডিকেল"],
        22.8289,
        89.5374,
        "Khulna",
    ),
    (
        "Jashore 250 Bed General Hospital",
        ["jashore hospital", "jessore hospital", "jashore general", "যশোর হাসপাতাল", "যশোর জেনারেল"],
        23.1689,
        89.2090,
        "Jashore",
    ),
    # --- Barishal Division ---
    (
        "Sher-e-Bangla Medical College Hospital",
        ["sbmch", "barishal medical", "barisal medical", "বরিশাল মেডিকেল", "শেরেবাংলা মেডিকেল"],
        22.6864,
        90.3615,
        "Barishal",
    ),
    # --- Rangpur Division ---
    (
        "Rangpur Medical College Hospital",
        ["rpmch", "rangpur medical", "রংপুর মেডিকেল"],
        25.7528,
        89.2517,
        "Rangpur",
    ),
    (
        "M Abdur Rahim Medical College Hospital",
        ["dinajpur medical", "m abdur rahim", "দিনাজপুর মেডিকেল"],
        25.6106,
        88.6551,
        "Dinajpur",
    ),
    # --- Mymensingh Division ---
    (
        "Mymensingh Medical College Hospital",
        ["mmch", "mymensingh medical", "ময়মনসিংহ মেডিকেল", "মমেক"],
        24.7434,
        90.3984,
        "Mymensingh",
    ),
    # --- Other Major Dhaka Division Districts ---
    (
        "Shaheed Tajuddin Ahmad Medical College Hospital",
        ["tajuddin", "gazipur medical", "তাজউদ্দীন মেডিকেল", "গাজীপুর মেডিকেল"],
        23.9921,
        90.4247,
        "Gazipur",
    ),
    (
        "Narayanganj 300 Bed Hospital",
        ["narayanganj 300", "narayanganj hospital", "নারায়ণগঞ্জ হাসপাতাল", "খানপুর হাসপাতাল"],
        23.6247,
        90.4797,
        "Narayanganj",
    ),
    (
        "Faridpur Medical College Hospital",
        ["fmch", "faridpur medical", "ফরিদপুর মেডিকেল"],
        23.5893,
        89.8359,
        "Faridpur",
    ),
]

BLOOD_BANKS = [
    ("Sandhani DMCH Unit (simulated)", "01700000101", 23.7262, 90.3968),
    ("Quantum Blood Lab (simulated)", "01700000102", 23.7390, 90.4120),
    ("Red Crescent Blood Centre (simulated)", "01700000103", 23.7600, 90.3600),
    ("Badhan DU Zone (simulated)", "01700000104", 23.7340, 90.3925),
    ("Thalassemia Foundation Blood Bank (simulated)", "01700000105", 23.7580, 90.3890),
    ("Uttara Community Blood Bank (simulated)", "01700000106", 23.8700, 90.3950),
]

AREAS = [
    ("Dhanmondi", 23.7465, 90.3760),
    ("Mohammadpur", 23.7650, 90.3580),
    ("Mirpur", 23.8060, 90.3680),
    ("Gulshan", 23.7925, 90.4078),
    ("Banani", 23.7940, 90.4040),
    ("Uttara", 23.8700, 90.3990),
    ("Motijheel", 23.7330, 90.4170),
    ("Old Dhaka", 23.7100, 90.4070),
    ("Badda", 23.7800, 90.4260),
    ("Bashundhara", 23.8150, 90.4320),
    ("Shahbagh", 23.7380, 90.3950),
    ("Farmgate", 23.7580, 90.3890),
    ("Khilgaon", 23.7510, 90.4250),
    ("Jatrabari", 23.7100, 90.4350),
    ("Tejgaon", 23.7640, 90.3990),
]

# Approximate blood group distribution in Bangladesh.
GROUP_WEIGHTS = {"B+": 31, "O+": 29, "A+": 24, "AB+": 9, "O-": 2, "A-": 2, "B-": 2, "AB-": 1}

FIRST = [
    "Rahim",
    "Karim",
    "Nusrat",
    "Tanvir",
    "Farhana",
    "Sakib",
    "Mim",
    "Arif",
    "Sumaiya",
    "Imran",
    "Lamia",
    "Rafi",
    "Tania",
    "Hasan",
    "Jannat",
    "Fahim",
    "Ayesha",
    "Nayeem",
    "Sadia",
    "Rakib",
]
LAST = ["Ahmed", "Hossain", "Islam", "Rahman", "Khan", "Chowdhury", "Akter", "Uddin", "Sarker", "Kabir"]


def seed(db: Session, donors: int = 200, rng_seed: int = 327) -> dict:
    rng = random.Random(rng_seed)
    created = {"hospitals": 0, "blood_banks": 0, "donors": 0}

    existing_hospitals = set(db.scalars(select(Hospital.name)))
    for name, aliases, lat, lng, city in HOSPITALS:
        if name not in existing_hospitals:
            db.add(Hospital(name=name, aliases=aliases, city=city, lat=lat, lng=lng, verified=True))
            created["hospitals"] += 1

    if not db.scalar(select(BloodBank.id).limit(1)):
        for name, phone, lat, lng in BLOOD_BANKS:
            db.add(BloodBank(name=name, city="Dhaka", phone=phone, lat=lat, lng=lng))
            created["blood_banks"] += 1

    for email, name, role in [
        ("admin@demo.roktodoot.org", "Demo Admin", "admin"),
        ("requester@demo.roktodoot.org", "Demo Requester", "user"),
    ]:
        if not db.scalar(select(User.id).where(User.email == email)):
            db.add(
                User(
                    email=email,
                    name=name,
                    role=role,
                    phone="01800000001" if role == "user" else None,
                    phone_verified=role == "user",
                )
            )

    groups, weights = zip(*GROUP_WEIGHTS.items(), strict=True)
    today = date.today()
    for i in range(1, donors + 1):
        email = f"donor{i:03d}@demo.roktodoot.org"
        if db.scalar(select(User.id).where(User.email == email)):
            continue
        area, alat, alng = rng.choice(AREAS)
        u = User(
            email=email,
            name=f"{rng.choice(FIRST)} {rng.choice(LAST)}",
            phone=f"019{i:08d}",
            phone_verified=rng.random() < 0.8,
        )
        db.add(u)
        db.flush()
        last = None if rng.random() < 0.35 else today - timedelta(days=rng.randint(10, 400))
        db.add(
            DonorProfile(
                user_id=u.id,
                blood_group=rng.choices(groups, weights)[0],
                lat=alat + rng.uniform(-0.02, 0.02),
                lng=alng + rng.uniform(-0.02, 0.02),
                area=area,
                last_donation_date=last,
                available=rng.random() < 0.85,
                contacted_count=(c := rng.randint(0, 10)),
                accepted_count=rng.randint(0, c),
                label=f"D-{rng.randint(0, 0xFFFF):04X}",
            )
        )
        created["donors"] += 1

    db.commit()
    return created


if __name__ == "__main__":
    dbmod.init_db()
    with dbmod.SessionLocal() as s:
        print("Seeded:", seed(s))
