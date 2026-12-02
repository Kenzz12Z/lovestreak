/* Client-side Face Recognition Engine using @vladmandic/face-api (GitHub Pages / CDN Edition) */
(() => {
  const MODEL_URL = "https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model";
  const MATCH_THRESHOLD = 0.56;

  let loadPromise = null;
  let modelsReady = false;

  function distanceToSimilarity(dist) {
    return Math.round(Math.max(0, Math.min(100, (1.0 - dist / 1.1) * 100)));
  }

  function euclideanDistance(a, b) {
    let sum = 0;
    for (let i = 0; i < a.length; i++) {
      const diff = a[i] - b[i];
      sum += diff * diff;
    }
    return Math.sqrt(sum);
  }

  async function loadModels(onStatus) {
    if (modelsReady) return true;
    if (loadPromise) return loadPromise;

    loadPromise = (async () => {
      if (typeof faceapi === "undefined") {
        throw new Error("Library face-api.js gagal dimuat dari CDN. Pastikan koneksi internet aktif.");
      }
      if (onStatus) onStatus("Memuat model deteksi wajah (1/3)...");
      await faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URL);

      if (onStatus) onStatus("Memuat model landmark wajah (2/3)...");
      await faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL);

      if (onStatus) onStatus("Memuat model pengenalan wajah (3/3)...");
      await faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL);

      modelsReady = true;
      if (onStatus) onStatus("AI Pengenalan Wajah Siap");
      return true;
    })().catch((err) => {
      loadPromise = null;
      throw err;
    });

    return loadPromise;
  }

  function imageToWorkingCanvas(imgElement, maxDim = 1280) {
    const natW = imgElement.naturalWidth || imgElement.videoWidth || imgElement.width;
    const natH = imgElement.naturalHeight || imgElement.videoHeight || imgElement.height;
    const scale = Math.max(natW, natH) > maxDim ? maxDim / Math.max(natW, natH) : 1;
    const w = Math.max(1, Math.round(natW * scale));
    const h = Math.max(1, Math.round(natH * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(imgElement, 0, 0, w, h);
    return canvas;
  }

  function compressImageToJpegBlob(imgElement, maxDim = 1280, quality = 0.85) {
    return new Promise((resolve, reject) => {
      try {
        const canvas = imageToWorkingCanvas(imgElement, maxDim);
        canvas.toBlob(
          (blob) => {
            if (!blob) reject(new Error("Gagal mengompres gambar."));
            else resolve(blob);
          },
          "image/jpeg",
          quality
        );
      } catch (err) {
        reject(err);
      }
    });
  }

  async function detectAllNormalized(imgElement) {
    await loadModels();
    const workCanvas = imageToWorkingCanvas(imgElement, 1280);
    const options = new faceapi.SsdMobilenetv1Options({ minConfidence: 0.45 });
    const detections = await faceapi
      .detectAllFaces(workCanvas, options)
      .withFaceLandmarks()
      .withFaceDescriptors();

    return detections.map((det) => {
      const box = det.detection.box;
      return {
        descriptor: Array.from(det.descriptor),
        box: {
          x: Math.max(0, Math.min(1, box.x / workCanvas.width)),
          y: Math.max(0, Math.min(1, box.y / workCanvas.height)),
          width: Math.max(0, Math.min(1, box.width / workCanvas.width)),
          height: Math.max(0, Math.min(1, box.height / workCanvas.height)),
        },
      };
    });
  }

  async function detectSingleEnrollmentFace(imgElement) {
    const results = await detectAllNormalized(imgElement);
    if (results.length === 0) {
      return {
        ok: false,
        totalFaces: 0,
        error: "Wajah tidak terdeteksi. Gunakan foto wajah yang jelas dan cukup cahaya.",
      };
    }
    if (results.length > 1) {
      return {
        ok: false,
        totalFaces: results.length,
        error: `Terdeteksi ${results.length} wajah. Foto profil referensi harus hanya berisi 1 wajah (kamu sendiri).`,
      };
    }
    return {
      ok: true,
      totalFaces: 1,
      descriptor: results[0].descriptor,
      box: results[0].box,
    };
  }

  function classifyLocally(faces, meUser, partnerUser) {
    const n = faces.length;
    const senderDesc = meUser?.face_descriptor || null;
    const partnerDesc = partnerUser?.face_descriptor || null;
    const senderName = meUser?.display_name || "Kamu";
    const partnerName = partnerUser?.display_name || "Pasangan";

    if (n === 0) {
      return {
        detectedFaces: 0,
        matchCategory: "unrecognized",
        countsForStreak: false,
        annotatedBoxes: [],
      };
    }

    const dSender = faces.map((f) =>
      senderDesc ? euclideanDistance(f.descriptor, senderDesc) : null
    );
    const dPartner = faces.map((f) =>
      partnerDesc ? euclideanDistance(f.descriptor, partnerDesc) : null
    );

    let bestSIdx = null;
    let bestPIdx = null;

    if (n === 1) {
      const ds = dSender[0];
      const dp = dPartner[0];
      const sOk = ds !== null && ds < MATCH_THRESHOLD;
      const pOk = dp !== null && dp < MATCH_THRESHOLD;
      if (sOk && pOk) {
        if (ds <= dp) bestSIdx = 0;
        else bestPIdx = 0;
      } else if (sOk) {
        bestSIdx = 0;
      } else if (pOk) {
        bestPIdx = 0;
      }
    } else {
      let bestCost = null;
      for (let i = 0; i < n; i++) {
        const ds = dSender[i];
        if (ds === null || ds >= MATCH_THRESHOLD) continue;
        for (let j = 0; j < n; j++) {
          if (i === j) continue;
          const dp = dPartner[j];
          if (dp === null || dp >= MATCH_THRESHOLD) continue;
          const cost = ds + dp;
          if (bestCost === null || cost < bestCost) {
            bestCost = cost;
            bestSIdx = i;
            bestPIdx = j;
          }
        }
      }

      if (bestSIdx === null && bestPIdx === null) {
        let minS = null;
        let minP = null;
        for (let i = 0; i < n; i++) {
          if (dSender[i] !== null && dSender[i] < MATCH_THRESHOLD) {
            if (!minS || dSender[i] < minS.d) minS = { d: dSender[i], i };
          }
          if (dPartner[i] !== null && dPartner[i] < MATCH_THRESHOLD) {
            if (!minP || dPartner[i] < minP.d) minP = { d: dPartner[i], i };
          }
        }
        if (minS && minP) {
          if (minS.d <= minP.d) bestSIdx = minS.i;
          else bestPIdx = minP.i;
        } else if (minS) {
          bestSIdx = minS.i;
        } else if (minP) {
          bestPIdx = minP.i;
        }
      }
    }

    const annotatedBoxes = faces.map((f, i) => {
      if (i === bestSIdx) {
        const dist = Number(dSender[i].toFixed(4));
        return {
          ...f.box,
          role: "sender",
          label: senderName,
          distance: dist,
          similarity_pct: distanceToSimilarity(dist),
        };
      }
      if (i === bestPIdx) {
        const dist = Number(dPartner[i].toFixed(4));
        return {
          ...f.box,
          role: "partner",
          label: partnerName,
          distance: dist,
          similarity_pct: distanceToSimilarity(dist),
        };
      }
      return {
        ...f.box,
        role: "unknown",
        label: "Orang Lain",
        distance: null,
        similarity_pct: null,
      };
    });

    const matchedSender = bestSIdx !== null;
    const matchedPartner = bestPIdx !== null;
    const unknownFaces = n - (matchedSender ? 1 : 0) - (matchedPartner ? 1 : 0);

    let matchCategory = "unrecognized";
    let countsForStreak = false;
    if (matchedSender && matchedPartner) {
      matchCategory = "couple_verified";
      countsForStreak = true;
    } else if (matchedSender && !matchedPartner && unknownFaces === 0) {
      matchCategory = "solo_self";
      countsForStreak = true;
    } else if (matchedSender && !matchedPartner && unknownFaces > 0) {
      matchCategory = "with_other";
      countsForStreak = true;
    } else if (!matchedSender && matchedPartner && unknownFaces === 0) {
      matchCategory = "solo_partner";
      countsForStreak = true;
    }

    return {
      detectedFaces: n,
      matchedSender,
      matchedPartner,
      unknownFaces,
      matchCategory,
      countsForStreak,
      annotatedBoxes,
    };
  }

  async function analyzeCoupleImage(imgElement, meUser, partnerUser) {
    const faces = await detectAllNormalized(imgElement);
    const classification = classifyLocally(faces, meUser, partnerUser);
    return {
      descriptors: faces.map((f) => f.descriptor),
      boxes: faces.map((f) => f.box),
      ...classification,
    };
  }

  function drawFaceOverlay(canvas, imgElement, annotatedBoxes) {
    if (!canvas || !imgElement) return;
    const width = imgElement.clientWidth || imgElement.width || 0;
    const height = imgElement.clientHeight || imgElement.height || 0;
    if (!width || !height) return;

    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, width, height);

    if (!annotatedBoxes || annotatedBoxes.length === 0) return;

    const palette = {
      sender: { stroke: "#fb7185", bg: "rgba(244, 63, 94, 0.9)" },
      partner: { stroke: "#fbbf24", bg: "rgba(217, 119, 6, 0.92)" },
      unknown: { stroke: "#94a3b8", bg: "rgba(71, 85, 105, 0.9)" },
    };

    annotatedBoxes.forEach((b) => {
      const x = b.x * width;
      const y = b.y * height;
      const w = b.width * width;
      const h = b.height * height;
      const colors = palette[b.role] || palette.unknown;

      ctx.lineWidth = 2.5;
      ctx.strokeStyle = colors.stroke;
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(x, y, w, h, 8);
      } else {
        ctx.rect(x, y, w, h);
      }
      ctx.stroke();

      const text =
        b.similarity_pct !== null && b.similarity_pct !== undefined
          ? `${b.label} · ${b.similarity_pct}%`
          : b.label;
      ctx.font = "600 12px 'Plus Jakarta Sans', system-ui, sans-serif";
      const textWidth = ctx.measureText(text).width;
      const pillW = textWidth + 14;
      const pillH = 22;
      const pillX = Math.max(4, Math.min(width - pillW - 4, x));
      const pillY = y > pillH + 6 ? y - pillH - 4 : y + 4;

      ctx.fillStyle = colors.bg;
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(pillX, pillY, pillW, pillH, 6);
      } else {
        ctx.rect(pillX, pillY, pillW, pillH);
      }
      ctx.fill();

      ctx.fillStyle = "#ffffff";
      ctx.textBaseline = "middle";
      ctx.fillText(text, pillX + 7, pillY + pillH / 2 + 0.5);
    });
  }

  window.FaceEngine = {
    loadModels,
    detectSingleEnrollmentFace,
    analyzeCoupleImage,
    compressImageToJpegBlob,
    drawFaceOverlay,
    isReady: () => modelsReady,
  };
})();
