import { canAccessDeployment, getDocsByField } from "@/utils/Api_SeverSideCon"
import { generateAccessToken } from "@/utils/api"
import { envOrFail } from "@/utils/env"
import { withAuth } from "@/utils/middleware"
import { AuthedNextApiHandler, IDeployment } from "@/utils/types"
import axios from "axios"
import { NextApiResponse } from "next"

const gcpProjectId = envOrFail(
  "NEXT_PUBLIC_GCP_PROJECT_ID",
  process.env.NEXT_PUBLIC_GCP_PROJECT_ID,
)

const getDeploymentVariables = async (
  req: AuthedNextApiHandler,
  res: NextApiResponse,
  id: string,
) => {
  try {
    const { isAdmin, email } = req.user

    if (!email) {
      return res.status(401).json({ message: "Unauthorized" })
    }

    const bucketName = `rad-lab-${gcpProjectId}`

    const [deployment] = (await getDocsByField(
      "deployments",
      "deploymentId",
      id,
    )) as IDeployment[] | undefined[]

    if (!deployment) {
      return res.status(400).json({ message: "Not found" })
    }

    if (!canAccessDeployment(deployment, email, isAdmin)) {
      return res.status(403).json({ message: "Forbidden" })
    }
    const fileName = `deployments/${deployment.module}_${deployment.deploymentId}/files/terraform.tfvars.json`
    const token = await generateAccessToken()

    if (!token) {
      throw new Error("Failed to generate access token")
    }

    const response = await axios({
      method: "GET",
      url: `https://storage.googleapis.com/${bucketName}/${fileName}`,
      headers: {
        Authorization: `Bearer ${token}`,
      },
    })

    return res.status(200).json(response.data)
  } catch (error: any) {
    console.error(error)
    return res.status(error?.response?.status || 500).json({
      message: error?.response?.statusText || "Internal server error",
    })
  }
}

const handler = async (req: AuthedNextApiHandler, res: NextApiResponse) => {
  const { id } = req.query
  if (typeof id !== "string") throw new Error("Deployment ID must be a string")

  try {
    if (req.method === "GET") return getDeploymentVariables(req, res, id)
    return res.status(405).json({ message: "Method Not Allowed" })
  } catch (error) {
    console.error(error)
    return res.status(500).json({ message: "Internal Server Error" })
  }
}

export default withAuth(handler)
