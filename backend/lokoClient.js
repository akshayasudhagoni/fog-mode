
const BASE_URL = process.env.LOKO_BASE_URL;
const API_KEY = process.env.LOKO_API_KEY;

async function lokoRequest(endpoint, method = "GET", body = null) {
    if (!BASE_URL || !API_KEY) {
        throw new Error("Loko API configuration is missing.");
    }

    const options = {
        method,
        headers: {
            "X-API-Key": API_KEY
        }
    };

    if (body !== null) {
        options.headers["Content-Type"] = "application/json";
        options.body = JSON.stringify(body);
    }

    const response = await fetch(`${BASE_URL}${endpoint}`, options);

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
        const error = new Error(
            data.error || `Loko API request failed (${response.status})`
        );
        error.status = response.status;
        throw error;
    }

    return data;
}

module.exports = { lokoRequest };
