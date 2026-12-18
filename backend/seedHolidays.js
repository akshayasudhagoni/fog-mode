const { PutCommand } = require("@aws-sdk/lib-dynamodb");
const { docClient, HOLIDAYS_TABLE } = require("./dynamoClient");

const holidays = [
    { holidayDate: "2026-12-25", name: "Christmas", region: "All India", rushDays: 2 },
    { holidayDate: "2027-01-01", name: "New Year's Day", region: "All India", rushDays: 1 },
    { holidayDate: "2027-01-14", name: "Makar Sankranti / Pongal", region: "South & West India", rushDays: 3 },
    { holidayDate: "2027-01-15", name: "Sankranti / Pongal Day 2", region: "Andhra, Telangana, TN", rushDays: 2 },
    { holidayDate: "2027-01-26", name: "Republic Day", region: "All India", rushDays: 1 },
    { holidayDate: "2027-03-22", name: "Holi", region: "North & Central India", rushDays: 2 },
    { holidayDate: "2027-03-10", name: "Eid-ul-Fitr", region: "All India", rushDays: 2 },
    { holidayDate: "2027-08-15", name: "Independence Day", region: "All India", rushDays: 1 },
    { holidayDate: "2027-10-09", name: "Durga Puja / Dussehra", region: "East & North India", rushDays: 4 },
    { holidayDate: "2027-10-29", name: "Diwali", region: "All India", rushDays: 4 }
];

async function seed() {
    for (const h of holidays) {
        await docClient.send(
            new PutCommand({ TableName: HOLIDAYS_TABLE, Item: h })
        );
        console.log(`Seeded: ${h.holidayDate} - ${h.name}`);
    }
    console.log("Done seeding FogModeHolidays!");
}

seed().catch(console.error);