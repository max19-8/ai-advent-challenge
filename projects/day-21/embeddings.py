"""Одна модель и один способ подготовки текста для обеих стратегий."""

import torch
from transformers import AutoModel, AutoTokenizer

MODEL = "intfloat/multilingual-e5-small"
REVISION = "614241f622f53c4eeff9890bdc4f31cfecc418b3"
PREFIX = "passage: "
BUDGET = 384
DIM = 384


class Encoder:
    def __init__(self):
        self.tokenizer = AutoTokenizer.from_pretrained(MODEL, revision=REVISION, use_fast=True)
        self.model = AutoModel.from_pretrained(MODEL, revision=REVISION).eval()
        if self.model.config.hidden_size != DIM:
            raise ValueError("Неожиданная размерность модели")
        self.explained = False

    def measure(self, text):
        return len(self.tokenizer(PREFIX + text, truncation=False, verbose=False)["input_ids"])

    def offsets(self, text):
        encoded = self.tokenizer(text, add_special_tokens=False, return_offsets_mapping=True,
                                 truncation=False, verbose=False)
        return encoded["offset_mapping"]

    @torch.inference_mode()
    def encode(self, texts, *, prefix=PREFIX):
        inputs = self.tokenizer([prefix + t for t in texts], return_tensors="pt",
                                padding=True, truncation=False)
        if inputs.input_ids.shape[1] > BUDGET:
            raise ValueError("Текст с префиксом и служебными токенами превышает бюджет")
        hidden = self.model(**inputs).last_hidden_state
        mask = inputs.attention_mask.unsqueeze(-1)
        pooled = (hidden * mask).sum(1) / mask.sum(1)
        vectors = torch.nn.functional.normalize(pooled, dim=1)
        if not torch.isfinite(vectors).all() or not torch.allclose(
                vectors.norm(dim=1), torch.ones(len(texts)), atol=1e-5):
            raise ValueError("Некорректный эмбеддинг")
        if not self.explained:
            count = int(mask[0].sum())
            print("Пример входа E5:", repr((prefix + texts[0])[:160]))
            print("Первые токены:", self.tokenizer.convert_ids_to_tokens(
                inputs.input_ids[0, :min(12, count)].tolist()))
            print(f"Векторы {count} позиций × {DIM} чисел → среднее по маске → L2-нормализация")
            print("Первые 6 чисел вектора:", vectors[0, :6].tolist(), flush=True)
            self.explained = True
        return vectors.cpu().numpy().astype("<f4", copy=False)
